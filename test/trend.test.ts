/** Trends (#25, #26): gaps over time from the change map, sparklines, and "rising" as a slope, not a spike. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const { trend, sparkline, rising } = await import("../src/trend.ts");

const T0 = Date.parse("2024-01-01T12:00:00Z") / 1000; // a Monday
function git(repo: string, args: string[], day?: number) {
  const env = day !== undefined ? { ...process.env, GIT_AUTHOR_DATE: `@${T0 + day * 86400}`, GIT_COMMITTER_DATE: `@${T0 + day * 86400}` } : process.env;
  return execFileSync("git", ["-C", repo, ...args], { stdio: "pipe", env }).toString();
}
function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}
const fns = (names: string[]) => names.map((n) => `export function ${n}() {\n  return 1;\n}\n`).join("\n");

test("weekly series per folder: values carry over, fixes count in their week", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-trend-"));
  git(r, ["init", "-q", "-b", "main"]);
  git(r, ["config", "user.email", "t@example.com"]);
  git(r, ["config", "user.name", "Tester"]);
  write(r, "src/a.ts", fns(["a1"]));
  git(r, ["add", "-A"]);
  git(r, ["commit", "-qm", "week 1"], 0);
  write(r, "src/a.ts", fns(["a1", "a2"]));
  git(r, ["commit", "-qam", "week 2"], 7);
  // week 3: nothing
  write(r, "src/a.ts", fns(["a1", "a2"]).replace("return 1;\n}\n\nexport function a2", "return 2;\n}\n\nexport function a2"));
  git(r, ["commit", "-qam", "fix: a1 returned the wrong value"], 21);
  write(r, "src/a.test.ts", "import { a1, a2 } from './a';\nit('x', () => { a1(); a2(); });\n");
  git(r, ["add", "-A"]);
  git(r, ["commit", "-qm", "test a"], 28);

  await build(r, { history: true });
  const db = connect(r);
  const t = trend(db, { every: "week" });
  db.close();
  assert.equal(t.periods.length, 5);
  const src = t.series["src"].map((p) => `${p.functions}f ${p.gaps}g ${p.untested}u ${p.fixes}x`);
  assert.deepEqual(src, [
    "1f 2g 1u 0x", // a1: no tests, no doc
    "2f 4g 2u 0x",
    "2f 4g 2u 0x", // nothing happened: carried over
    "2f 4g 2u 1x", // the fix
    "2f 2g 0u 0x", // tests arrived: only the no-doc gaps remain
  ]);
  assert.deepEqual(t.series["src/a.ts"].map((p) => p.gaps), [2, 4, 4, 4, 2]);
  assert.equal(t.series[""].at(-1)!.gaps, 2, "the root rolls everything up");
});

test("sparklines and rising", () => {
  assert.equal(sparkline([0, 0, 0]), "▁▁▁");
  assert.equal(sparkline([1, 2, 3, 4, 5, 6, 7, 8]), "▁▂▃▄▅▆▇█");
  assert.ok(rising([1, 2, 3, 3, 4, 5, 6, 7]), "steadily up");
  assert.ok(!rising([1, 1, 1, 1, 1, 1, 1, 9]), "one spike isn't a slope");
  assert.ok(!rising([5, 6, 4, 7, 3, 8, 2, 6]), "noise isn't a slope");
});
