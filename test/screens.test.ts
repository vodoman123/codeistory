/** SwiftUI and Compose screens as entry points, found where they're presented; their flows show actions. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { before, test } from "node:test";

const { initParsers } = await import("../src/parse.ts");
const { connect } = await import("../src/store.ts");
const { screenName } = await import("../src/entries.ts");
const { e2eFlow, renderE2E } = await import("../src/e2e.ts");
const { resolveLink } = await import("../src/deeplink.ts");
const views = await import("../src/views.ts");

before(() => initParsers());

const { makeRepo } = await import("./helpers/native-app.ts");

test("screen names read like the screen", () => {
  assert.equal(screenName("HomeView"), "Home");
  assert.equal(screenName("PlayersSheet"), "Players sheet");
  assert.equal(screenName("TVScreenView"), "TV screen");
  assert.equal(screenName("View"), "View");
});

test("SwiftUI and Compose screens are entries; parts, labels and request interception aren't", async () => {
  const r = await makeRepo();
  const db = connect(r);
  const rows = views.entryRows(db) as any[];
  const screens = rows.filter((e) => e.label.startsWith("screen ")).map((e) => e.label).sort();
  assert.deepEqual(screens, [
    "screen Editor", "screen Home (Android)", "screen Home (iOS)", "screen Note list (Android)", "screen Note list (iOS)", "screen Notes app", "screen Settings", "screen Settings sheet", "screen Shop", "screen TV home",
  ]);
  const home = rows.find((e) => e.label === "screen Home (iOS)");
  assert.equal(home.path, "Notes/HomeView.swift", "listed where it's defined, not where it's presented");
  assert.equal(rows.find((e) => e.label === "screen Settings").url, "settings", "the nav route it's under");
  for (const part of ["Note tile", "Note row", "Empty badge", "Badge"]) assert.ok(!screens.includes(`screen ${part}`), part);
  assert.ok(!rows.some((e) => e.kind === "route"), "page.route is Playwright, not a server");
  db.close();
});

test("a screen's flow shows what it does: actions as branches, no layout", async () => {
  const r = await makeRepo();
  const db = connect(r);
  const row = (views.entryRows(db) as any[]).find((e) => e.label === "screen Home (iOS)");
  const text = renderE2E((await e2eFlow(r, db, row, 1))!);
  assert.match(text, /if screen appears[^\n]*(\n[│ ]*[└├][^\n]*){0,1}?Store\.shared\.load\(\)/);
  assert.match(text, /if user taps “New note”[^\n]*(\n[│ ]*[└├][^\n]*){0,1}?Store\.shared\.create\(\)/);
  assert.doesNotMatch(text, /padding|font\(|VStack|Text\(|Button\(/, "layout and modifiers are left out");

  const kt = (views.entryRows(db) as any[]).find((e) => e.label === "screen Home (Android)");
  const ktext = renderE2E((await e2eFlow(r, db, kt, 1))!);
  assert.match(ktext, /if screen appears\n[│ ]*└─ ▾ Repo\.load\(\)/);
  assert.match(ktext, /if user taps “New note”\n[│ ]*└─ ▾ Repo\.create\(\)/);
  assert.doesNotMatch(ktext, /Modifier|Column\(|LaunchedEffect/);
  assert.match(ktext, /if user taps “Share”\n[│ ]*└─ ▾ Repo\.share\(\)/, "the app's own button component, labelled by its text");
  assert.match(ktext, /if user taps “Open settings”\n[│ ]*└─ ▾ Repo\.settings\(\)/, "clickable, labelled by onClickLabel");
  db.close();
});

test("one name, two platforms: labels say which, and a bare name offers both", async () => {
  const r = await makeRepo();
  const db = connect(r);
  const both = views.matchEntries(views.entryRows(db), "Home").map((e: any) => e.label).sort();
  assert.deepEqual(both, ["screen Home (Android)", "screen Home (iOS)"]);
  const l = resolveLink(r, db, "Home");
  assert.equal(l.alsoMatches?.length, 1, "the other one is offered, not hidden");
  db.close();
});

test("a link to a screen opens its flow, by its name or its type", async () => {
  const r = await makeRepo();
  const db = connect(r);
  assert.match(resolveLink(r, db, "Shop").opens, /^flow "screen Shop"$/);
  assert.match(resolveLink(r, db, "ShopView").opens, /^flow "screen Shop"$/);
  db.close();
});
