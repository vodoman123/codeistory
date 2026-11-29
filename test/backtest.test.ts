/** Backtest: labels come only from later commits, and the card never sees the future. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { backtest, wilson } = await import("../src/backtest.ts");
const { build } = await import("../src/indexer.ts");

const DAY = 86400;
const T0 = Date.parse("2024-01-01T00:00:00Z") / 1000;

function git(repo: string, args: string[], when?: number) {
  const env = when ? { ...process.env, GIT_AUTHOR_DATE: `@${when}`, GIT_COMMITTER_DATE: `@${when}` } : process.env;
  return execFileSync("git", ["-C", repo, ...args], { stdio: "pipe", env }).toString();
}

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

function commit(repo: string, msg: string, day: number) {
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", msg], T0 + day * DAY);
}

const src = (f: string, g: string) => `export function f(x: number) {\n  return ${f};\n}\n\nexport function g(x: number) {\n  return ${g};\n}\n`;

test("labels come from later fixes only, and past fixes stop at the change", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-bt-"));
  git(r, ["init", "-q", "-b", "main"]);
  git(r, ["config", "user.email", "t@example.com"]);
  git(r, ["config", "user.name", "Tester"]);
  write(r, "src/a.ts", src("x", "x"));
  commit(r, "add f and g", 0); // later fixed (f, day 20): needed a fix
  write(r, "src/a.ts", src("x + 1", "x"));
  commit(r, "feat: f adds one", 10); // f fixed on day 20: needed a fix
  write(r, "src/a.ts", src("x + 2", "x"));
  commit(r, "fix: f was off by one", 20); // nothing fixes it later
  write(r, "src/a.ts", src("x + 3", "x * 2"));
  commit(r, "feat: change f and g", 30); // f has 1 past fix by now; no later fix
  write(r, "src/b.ts", "export function h() {\n  return 1;\n}\n");
  commit(r, "add h", 200); // outside the window: hasn't had 90 days yet

  await build(r, { history: true });
  const report = await backtest(r, { since: "all", windowDays: 90, lanes: 0 }); // pins v0's factors
  const by = Object.fromEntries(report.rows.map((x) => [x.subject, x]));
  assert.deepEqual(Object.keys(by), ["add f and g", "feat: f adds one", "fix: f was off by one", "feat: change f and g"]);

  assert.equal(by["add f and g"].neededFix, true);
  assert.deepEqual(by["add f and g"].fixedFunctions, ["src/a.ts::f"]);
  assert.equal(by["feat: f adds one"].neededFix, true);
  assert.equal(by["fix: f was off by one"].neededFix, false, "a fix isn't its own later fix");
  assert.equal(by["feat: change f and g"].neededFix, false);

  // The card at each change saw only the past.
  assert.equal(by["feat: f adds one"].factors.hotspot, 0, "the day-20 fix is in the future here");
  assert.equal(by["fix: f was off by one"].factors.hotspot, 0, "a fix isn't its own past fix");
  assert.equal(by["feat: change f and g"].factors.hotspot, 1, "by day 30, f has one past fix");

  assert.equal(report.changes, 4);
  assert.equal(report.lanes.quick.changes + report.lanes.normal.changes + report.lanes.careful.changes, 4);
  assert.equal(report.whereToLook.fixedChanges, 2);
});

test("Wilson intervals", () => {
  const [lo, hi] = wilson(5, 6);
  assert.ok(lo > 0.43 && lo < 0.44 && hi > 0.96 && hi < 0.98, `${lo} ${hi}`);
  assert.deepEqual(wilson(0, 0), [0, 1]);
});
