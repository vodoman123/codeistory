/**
 * UI tests (XCUITest, Compose and Espresso tests) linked to the screens they exercise, only when that is exact:
 *
 *   screenshot  a screenshot the test took was matched to the screen (cis shots --from, R-02/R-03), and the
 *               test is in this repo;
 *   name        in a file that drives the UI, a test's class or method name contains exactly one screen's name
 *               as whole words (ShopTests, testShopShowsLockedGames → Shop), on the test's own platform;
 *   loads       a test or a browser-driving script names the HTML page it opens ("phone.html").
 *
 * A UI test runs the screen from outside, so it never shows up as a call: without this, a native app's screens
 * read "no tests" while its UI tests press every button.
 */

import { guardAt, type Entry } from "./entries.ts";
import type { FileFacts } from "./parse.ts";
import type { Shot } from "./shots.ts";
import { wordsOf } from "./testshots.ts";

// calls a test makes when it drives an app's UI
const DRIVES_UI = new Set(["XCUIApplication", "createComposeRule", "createAndroidComposeRule", "onNodeWithText", "onNodeWithTag", "onNodeWithContentDescription", "UiDevice", "ActivityScenario", "launchActivity", "onView", "ActivityScenarioRule"]);
const UI_PATH = /(^|\/)\w*UITests?\/|(^|\/)(androidTest|uiTest|uitest)\//;

export interface UiTestLink {
  entry: Entry;
  test: string; // the test file
  name: string; // the test: ShopTests.testBuy
  how: "screenshot" | "name" | "loads";
}

const platformOf = (p: string) => (p.endsWith(".swift") ? "swift" : /\.kts?$/.test(p) ? "kotlin" : "other");

const containsSeq = (hay: string[], needle: string[]) => {
  for (let i = 0; i + needle.length <= hay.length; i++) if (needle.every((w, j) => hay[i + j] === w)) return true;
  return false;
};

export function linkUiTests(facts: Map<string, FileFacts>, entries: Entry[], shots: Shot[]): UiTestLink[] {
  const screens = entries
    .filter((e) => e.kind === "screen" && e.label.startsWith("screen ") && e.targetId)
    .map((e) => ({ e, words: wordsOf(e.label.replace(/^screen /, "").replace(/ \([^)]*\)$/, "")), platform: platformOf(e.path) }));
  const uiFiles = [...facts].filter(([p, ff]) => ff.isTest && (UI_PATH.test(p) || ff.functions.some((f) => f.calls.some((c) => DRIVES_UI.has(c))) || ff.fileCalls.some((c) => DRIVES_UI.has(c))));
  const out = new Map<string, UiTestLink>();
  // a test built only for tvOS can't run an iPhone-only screen: platforms must overlap (unguarded code builds for all)
  const overlaps = (l: UiTestLink) => {
    const t = facts.get(l.test);
    const fn = t?.functions.find((f) => f.name === l.name);
    const tp = fn ? guardAt(t, fn.start) : null;
    const sp = l.entry.platforms ?? null;
    return tp === null || sp === null || tp.some((p) => sp.includes(p));
  };
  const add = (l: UiTestLink) => {
    if (overlaps(l)) out.set(`${l.entry.targetId ?? l.entry.path}\t${l.test}\t${l.name}`, l);
  };

  // 1. by screenshot: "ShopTests/testBuy()" took a picture matched to Shop
  const byTestName = new Map<string, { path: string; name: string }>();
  for (const [p, ff] of facts) {
    if (!ff.isTest) continue;
    for (const f of ff.functions) byTestName.set(f.name, { path: p, name: f.name });
  }
  for (const s of shots) {
    const entry = entries.find((e) => e.app === s.app && e.label === s.label && e.path === s.path);
    if (!entry?.targetId) continue;
    for (const g of s.gallery ?? []) {
      if (!g.test) continue;
      const t = byTestName.get(g.test.replace("/", ".").replace(/\(\)$/, ""));
      if (t) add({ entry, test: t.path, name: t.name, how: "screenshot" });
    }
  }

  // 2. by name: the test's class or method names exactly one screen
  for (const [p, ff] of uiFiles) {
    const plat = platformOf(p);
    const mine = screens.filter((s) => s.platform === plat);
    const pickOne = (w: string[]) => {
      let c = mine.filter((s) => s.words.length && containsSeq(w, s.words));
      c = c.filter((x) => !c.some((o) => o.words.length > x.words.length && containsSeq(o.words, x.words)));
      return new Set(c.map((x) => x.e.targetId)).size === 1 ? c[0] : null;
    };
    for (const f of ff.functions) {
      if (f.nested || !/^test|\.test/.test(f.short.replace(/^`/, "")) && plat === "swift") continue;
      const cls = f.name.includes(".") ? f.name.slice(0, f.name.lastIndexOf(".")) : "";
      const method = wordsOf(f.short.replace(/^test/, ""));
      const hit = pickOne(method) ?? pickOne(wordsOf(cls.replace(/(UI)?Tests?$/, "")));
      if (hit) add({ entry: hit.e, test: p, name: f.name, how: "name" });
    }
  }
  // 3. a test or a script driving a browser that names the HTML page it opens tests that page
  const drivesBrowser = (ff: FileFacts) => ff.imports.some((i) => /(^|\/)(@playwright\/test|playwright|playwright-core|puppeteer|puppeteer-core)(\/|$)/.test(i));
  const pages = entries.filter((e) => e.kind === "screen" && e.module && /\.html?$/i.test(e.path));
  for (const [p, ff] of facts) {
    // (a JavaScript test or a script driving a browser: a Kotlin test that reads the page as text doesn't open it)
    if (!(drivesBrowser(ff) || (ff.isTest && /\.([cm]?[jt]sx?)$/.test(p))) || !ff.pageRefs?.length) continue;
    for (const page of pages) {
      const lp = page.path.toLowerCase();
      if (ff.pageRefs.some((r) => lp === r.toLowerCase() || lp.endsWith("/" + r.toLowerCase()))) add({ entry: page, test: p, name: p, how: "loads" });
    }
  }
  return [...out.values()];
}
