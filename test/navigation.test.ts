/** One navigation across cis serve, readable titles, screens leading with actions, tiles agreeing with questions. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";

const { initParsers } = await import("../src/parse.ts");
const { connect } = await import("../src/store.ts");
const { e2eFlow, renderE2E } = await import("../src/e2e.ts");
const views = await import("../src/views.ts");
const { makeRepo } = await import("./helpers/native-app.ts");

before(() => initParsers());

test("the code map carries the app's navigation, and the app links to the code map", () => {
  const map = readFileSync(join(import.meta.dirname, "../src/viewer-page.ts"), "utf8");
  const app = readFileSync(join(import.meta.dirname, "../src/app-page.ts"), "utf8");
  for (const [href, text] of [["/#inbox", "Inbox"], ["/#reqs", "Requirements"], ["/#import", "Import"]]) assert.match(map, new RegExp(`<a href="${href}" class="srv">${text}</a>`));
  assert.match(map, /<a class="on">Code map<\/a>/);
  assert.match(map, /if \(SERVED\) document\.body\.classList\.add\("served"\)/, "served-only links hide in the static file");
  assert.match(app, /<a href="\/map">Code map<\/a>/);
});

test("where a native app starts reads as a name, not 'Activity main activity page'", () => {
  const map = readFileSync(join(import.meta.dirname, "../src/viewer-page.ts"), "utf8");
  assert.match(map, /return "App: " \+ human/);
  assert.match(map, /return "Android: " \+ a2/);
});

test("a screen's flow leads with what the user can do; views that only draw stay closed", async () => {
  const r = await makeRepo();
  const db = connect(r);
  const home = (views.entryRows(db) as any[]).find((e) => e.label === "screen Home (iOS)");
  const text = renderE2E((await e2eFlow(r, db, home, 2))!);
  const lines = text.split("\n").slice(1);
  assert.match(lines[0], /if (screen appears|user taps)/, "the first step is an action");
  assert.doesNotMatch(text, /▾ NoteTile\.body\(\)/, "NoteTile only draws: not expanded");
  db.close();
});
