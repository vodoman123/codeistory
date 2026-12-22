/** cis shots --from: screenshots the UI tests saved, attached to the screens they show; never guessed. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { before, test } from "node:test";

const { initParsers } = await import("../src/parse.ts");
const { connect } = await import("../src/store.ts");
const { importShots, renderImport, wordsOf } = await import("../src/testshots.ts");
const { loadShots } = await import("../src/shots.ts");
const { resolveLink } = await import("../src/deeplink.ts");
const { makeRepo } = await import("./helpers/native-app.ts");

before(() => initParsers());

const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");

function folder(files: Record<string, number>): string {
  const d = mkdtempSync(join(tmpdir(), "cis-uitest-"));
  for (const [name, age] of Object.entries(files)) {
    const p = join(d, name);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, PNG);
    const t = Date.now() / 1000 - age;
    utimesSync(p, t, t);
  }
  return d;
}

test("words of a file name", () => {
  assert.deepEqual(wordsOf("android-tv-1-home"), ["android", "tv", "1", "home"]);
  assert.deepEqual(wordsOf("PlayersSheet_2"), ["players", "sheet", "2"]);
});

test("names that start with a screen attach to it; the rest are listed with the line that maps them", async () => {
  const r = await makeRepo();
  const db = connect(r);
  const older = folder({ "shop_locked.png": 500 });
  const newer = folder({
    "shop_locked.png": 10, // the newest copy of a name wins
    "ios/shop-buy.png": 20,
    "android-1-home.png": 30, // platform word: the Compose Home, not the SwiftUI one
    "ios-home.png": 30,
    "home-2.png": 40, // Home is a screen on two platforms and nothing says which
    "quiz_Prompt-Shop.png": 50, // mentions Shop later: a board listing its parts, not the Shop screen
    "SettingsSheet-dark.png": 60, // the longest name: Settings sheet, not Settings
    "board-1.png": 70,
    "board-2.png": 70,
  });
  const res = importShots(r, db, [older, newer]);
  const got = Object.fromEntries(res.attached.map((a) => [a.screen, a.files.sort()]));
  assert.deepEqual(got, {
    "screen Home (Android)": ["android-1-home.png"],
    "screen Home (iOS)": ["ios-home.png"],
    "screen Settings sheet": ["SettingsSheet-dark.png"],
    "screen Shop": ["shop-buy.png", "shop_locked.png"],
  });
  const um = Object.fromEntries(res.unmatched.map((u) => [u.pattern, u]));
  assert.equal(um["board-*.png"]?.count, 2, "grouped");
  assert.match(res.unmatched.find((u) => u.examples.includes("home-2.png"))!.why, /2 places; say which with "Home @ <path part>"/);
  assert.ok(res.unmatched.some((u) => u.examples.includes("quiz_Prompt-Shop.png")));
  assert.match(renderImport(res), /"map": \{ "board-\*\.png": "<screen>" \}/);

  // copied, never moved; the newest copy is the one kept
  const shop = loadShots(r).find((s) => s.label === "screen Shop")!;
  assert.equal(shop.source, "tests");
  assert.equal(shop.gallery!.length, 2);
  assert.ok(existsSync(join(r, ".codeistory", "shots", shop.gallery![0].image)));
  assert.ok(existsSync(join(newer, "shop_locked.png")) && existsSync(join(older, "shop_locked.png")));
  assert.ok(shop.gallery!.every((g) => !g.image.includes(older.split("/").pop()!)));

  // the link says how many, and opens the section with them
  const l = resolveLink(r, db, "Shop");
  assert.equal(l.shows, "screenshot");
  assert.equal(l.screenshots, 2);
  db.close();
});

test("a map line attaches what names don't settle, with @ to pick a platform", async () => {
  const r = await makeRepo();
  const db = connect(r);
  writeFileSync(join(r, "codeistory.shots.json"), JSON.stringify({ map: { "board-*": "Note list @ Notes/", "home-2*": "Home @ android" } }));
  const res = importShots(r, db, [folder({ "board-1.png": 1, "home-2.png": 1 })]);
  assert.deepEqual(res.attached.map((a) => [a.screen, a.path]).sort(), [
    ["screen Home (Android)", "android/app/src/main/java/com/example/app/MainActivity.kt"],
    ["screen Note list (iOS)", "Notes/HomeView.swift"],
  ]);
  db.close();
});

test("run with no map, add a map, run again: the earlier screenshots are kept, nothing breaks", async () => {
  const r = await makeRepo();
  const db = connect(r);
  const shots = folder({ "shop_locked.png": 10, "board-1.png": 20, "phone-shop.png": 30 });
  const first = importShots(r, db, [shots]);
  assert.deepEqual(first.attached.map((a) => a.screen), ["screen Shop"]);
  assert.ok(first.unmatched.some((u) => u.examples.includes("phone-shop.png")), "phone isn't a platform word: it could be a guest's browser page");
  // a later commit, so the run's replaced shots are kept as history
  execFileSync("git", ["-C", r, "-c", "user.email=t@e", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "later"]);
  writeFileSync(join(r, "codeistory.shots.json"), JSON.stringify({ map: { "board-*": "Shop" } }));
  const second = importShots(r, db, [shots]);
  assert.deepEqual(second.attached.map((a) => [a.screen, a.files.length]), [["screen Shop", 2]]);
  const hist = join(r, ".codeistory", "shots", "history");
  assert.ok(existsSync(hist) && readdirSync(hist).length === 1, "the first run's Shop screenshots are kept under history/<commit>/tests/");
  db.close();
});

test("map values as printed (with or without 'screen ', with the platform), and a warning for one that names no screen", async () => {
  const r = await makeRepo();
  const db = connect(r);
  writeFileSync(join(r, "codeistory.shots.json"), JSON.stringify({ map: { "a-*": "Home (iOS)", "b-*": "screen Home (Android)", "c-*": "Lobbyx", "d-*": "Settngs sheet" } }));
  const res = importShots(r, db, [folder({ "a-1.png": 1, "b-1.png": 1, "c-1.png": 1 })]);
  assert.deepEqual(res.attached.map((a) => a.screen).sort(), ["screen Home (Android)", "screen Home (iOS)"]);
  assert.deepEqual(res.warnings[0], "map: no screen named 'Lobbyx' (cis entries lists the screens)");
  assert.match(res.warnings[1], /^map: no screen named 'Settngs sheet' \(did you mean .*'Settings sheet'/);
  assert.match(renderImport(res), /^map: no screen named 'Lobbyx'/);
  db.close();
});

test("a ~-separated part that is exactly a screen's name says which screen", async () => {
  const r = await makeRepo();
  const db = connect(r);
  const res = importShots(r, db, [folder({ "M~Mobile~Shop~Bought it.png": 1, "ios/M~Phones~Home~First open.png": 1, "M~Mobile~Picker~Every game.png": 1 })]);
  assert.deepEqual(res.attached.map((a) => [a.screen, a.files[0]]).sort(), [["screen Home (iOS)", "M~Phones~Home~First open.png"], ["screen Shop", "M~Mobile~Shop~Bought it.png"]]);
  assert.deepEqual(res.unmatched.map((u) => u.examples[0]), ["M~Mobile~Picker~Every game.png"], "Picker isn't a screen's whole name");
  db.close();
});

test("the page shows a screen's UI-test screenshots", () => {
  const page = readFileSync(join(import.meta.dirname, "../src/viewer-page.ts"), "utf8");
  assert.match(page, /tests \? "from UI tests"/);
  assert.match(page, /var strip = el\("div", "strip"\)/);
});
