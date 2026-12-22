/** cis card: what a branch or a commit range does to the codebase. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { buildCard, renderCard, resolveRange } = await import("../src/card.ts");
const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const views = await import("../src/views.ts");

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" }).toString();

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

// Each commit a minute after the last: whether a doc is older than its code mustn't depend on how fast the test runs.
let clock = 1_700_000_000;
function commit(repo: string, msg: string) {
  git(repo, "add", "-A");
  clock += 60;
  const when = `${clock} +0000`;
  execFileSync("git", ["-C", repo, "commit", "-q", "-m", msg], { stdio: "pipe", env: { ...process.env, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } });
}

/** main: pay() tested and documented, refund() with a past fix. */
function makeRepo(): string {
  const r = mkdtempSync(join(tmpdir(), "cis-card-"));
  git(r, "init", "-q", "-b", "main");
  git(r, "config", "user.email", "t@example.com");
  git(r, "config", "user.name", "Tester");
  write(r, "src/pay.ts", "/** Pays. */\nexport function pay(n: number) {\n  return n;\n}\n\n/** Refunds. */\nexport function refund(n: number) {\n  return -n;\n}\n");
  write(r, "src/pay.test.ts", "import { pay } from './pay';\nit('pays', () => expect(pay(1)).toBe(1));\n");
  commit(r, "add payments");
  write(r, "src/pay.ts", "/** Pays. */\nexport function pay(n: number) {\n  return n;\n}\n\n/** Refunds. */\nexport function refund(n: number) {\n  return -Math.abs(n);\n}\n");
  commit(r, "fix: refunds of negative amounts");
  return r;
}

// These tests pin lanes v0's factors; v1 has its own test below.
const card = async (r: string, spec?: string) => buildCard(r, resolveRange(r, spec), { lanes: 0 });

test("a branch with uncommitted work: added, changed, lost tests, gaps opened", async () => {
  const r = makeRepo();
  await build(r, { history: true });
  git(r, "checkout", "-q", "-b", "feature");
  // committed on the branch: pay() changes
  write(r, "src/pay.ts", "/** Pays. */\nexport function pay(n: number) {\n  return n * 100;\n}\n\n/** Refunds. */\nexport function refund(n: number) {\n  return -Math.abs(n);\n}\n");
  commit(r, "pay in cents");
  // uncommitted: a new untested, undocumented function, refund changes, and the test file is gone
  write(r, "src/retry.ts", "export function retry(f: () => void) {\n  f();\n}\n");
  write(r, "src/pay.ts", "/** Pays. */\nexport function pay(n: number) {\n  return n * 100;\n}\n\n/** Refunds. */\nexport function refund(n: number) {\n  return -Math.abs(n) * 100;\n}\n");
  rmSync(join(r, "src/pay.test.ts"));

  const c = await card(r);
  assert.equal(c.base.ref, "main");
  assert.equal(c.head.sha, null, "working tree");
  assert.deepEqual(c.counts, { added: 1, changed: 2, renamed: 0, removed: 0 });
  const by = Object.fromEntries(c.items.map((i) => [i.name, i]));
  assert.deepEqual(by.retry.gapsOpened, ["no-tests", "no-doc"]);
  assert.equal(by.retry.pastFixes, null, "a new function has no past");
  assert.deepEqual(by.pay.lostTests, ["src/pay.test.ts"]);
  assert.deepEqual(by.pay.gapsOpened, ["no-tests"]);
  assert.equal(by.refund.pastFixes, 1, "from the change map");
  assert.deepEqual(
    c.fixBeforeReview.map((f) => `${f.name}: ${f.problem}`),
    // refund's doc comment predates the fix that changed its body: commits are a minute apart, so it always shows
    // (retry's missing doc isn't a reason to hold the review: it's in the full list, below)
    ["retry: no tests", "pay: no tests", "pay: lost tests: src/pay.test.ts", "refund: doc may be stale: its doc comment"],
  );
  assert.ok(by.retry.gapsOpened.includes("no-doc"), "still reported in the full list (--all)");

  // docs/LANES.md v0: hotspot 1 (refund: 1 past fix) + untested 2 (retry, pay and refund: public, no tests)
  // = 3 points → normal
  assert.deepEqual(c.lane.factors, { size: 0, hotspot: 1, untested: 2, reach: 0, spread: 0 });
  assert.equal(c.lane.lane, "normal");
  assert.deepEqual(c.whereToLook.map((w) => `${w.name}: ${w.reason}`), [
    "pay: no tests · lost tests",
    "refund: no tests · 1 past fix",
    "retry: no tests · 3 lines",
  ]);

  const text = renderCard(c);
  assert.match(text, /^feature \+ working tree vs main \(\w+\)\s+NORMAL LANE/);
  assert.match(text, /Lane  3 untested functions · hotspot \(1 past fix\)/);
  assert.match(text, /Why   pay in cents  \(commit\)/, "the branch's reason, from its commit");
  assert.match(text, /1  src\/pay\.ts\s+pay\(\)\s+no tests · lost tests/);
  assert.match(text, /… 1 more \(--all\)/, "at most three items per list");
  assert.ok(text.split("\n").length <= 16, "about ten lines");
  assert.match(renderCard(c, true), /\+  src\/retry\.ts\s+retry\(\)\s+new · no tests/, "--all lists every change");

  // The change map follows main, not the checked-out branch.
  await build(r);
  const db = connect(r);
  assert.match(views.status(db).changeMap, /^2 commits on main/);
  db.close();
});

test("a commit range: renames, removals and closed gaps", async () => {
  const r = makeRepo();
  write(r, "src/pay.ts", "/** Pays. */\nexport function charge(n: number) {\n  return n;\n}\n");
  write(r, "src/pay.test.ts", "import { charge } from './pay';\nit('pays', () => expect(charge(1)).toBe(1));\n");
  write(r, "src/util.ts", "export function round(n: number) {\n  return Math.round(n);\n}\n");
  commit(r, "rename pay to charge, drop refund, add round");
  write(r, "src/util.test.ts", "import { round } from './util';\nit('rounds', () => expect(round(1.2)).toBe(1));\n");
  write(r, "src/util.ts", "/** Rounds. */\nexport function round(n: number) {\n  return Math.round(n);\n}\n");
  commit(r, "test and document round");

  const c = await card(r, "HEAD~2..HEAD");
  const by = Object.fromEntries(c.items.map((i) => [i.name, i]));
  assert.equal(by.charge.kind, "renamed");
  assert.equal(by.charge.renamedFrom, "src/pay.ts::pay");
  assert.equal(by.refund.kind, "removed");
  assert.equal(by.round.kind, "added");
  assert.deepEqual(by.round.gapsOpened, [], "added already tested and documented by the end of the range");

  const last = await card(r, "HEAD~1..HEAD");
  assert.deepEqual(last.closed.map((x) => `${x.name} ${x.what}`).sort(), ["round gained a doc", "round gained tests"]);
  assert.deepEqual(last.fixBeforeReview, []);
});

test("nothing changed", async () => {
  const r = makeRepo();
  const c = await card(r);
  assert.equal(c.items.length, 0);
  assert.match(renderCard(c), /No function changes\./);
});

test("lane v0 bands follow docs/LANES.md", async () => {
  const { laneOf } = await import("../src/lanes.ts");
  const base = { codeChanged: true, sourceLines: 0, maxPastFixes: 0, untested: 0, maxCallers: 0, ownerGroups: 1 };
  assert.equal(laneOf(base).lane, "quick");
  assert.equal(laneOf({ ...base, sourceLines: 300 }).lane, "normal", "size 2");
  assert.equal(laneOf({ ...base, sourceLines: 1000, maxPastFixes: 3 }).lane, "careful", "size 3 + hotspot 2");
  assert.equal(laneOf({ ...base, sourceLines: 5000, ownerGroups: 9, codeChanged: false }).lane, "quick", "no code changed");
  assert.deepEqual(
    laneOf({ codeChanged: true, sourceLines: 49, maxPastFixes: 2, untested: 3, maxCallers: 20, ownerGroups: 2 }).factors,
    { size: 0, hotspot: 1, untested: 2, reach: 2, spread: 1 },
  );
});

test("hotspot and reach count only functions whose own code changed", async () => {
  const r = makeRepo(); // refund() has a past fix
  await build(r, { history: true });
  // Only the tests change: refund gains a test, nothing else moves.
  write(r, "src/refund.test.ts", "import { refund } from './pay';\nit('refunds', () => expect(refund(1)).toBe(-1));\n");
  const c = await card(r);
  assert.equal(c.lane.inputs.maxPastFixes, 0, "refund's code didn't change");
  assert.equal(c.lane.lane, "quick");
  assert.deepEqual(c.closed.map((x) => `${x.name} ${x.what}`), ["refund gained tests"]);
});

test("AI review findings show on the card, marked inferred, and never move the lane", async () => {
  const { record } = await import("../src/infer.ts");
  const r = makeRepo();
  git(r, "checkout", "-q", "-b", "feature");
  write(r, "src/pay.ts", "/** Pays. */\nexport function pay(n: number) {\n  return n * 100;\n}\n\n/** Refunds. */\nexport function refund(n: number) {\n  return -Math.abs(n);\n}\n");
  const before = await card(r);
  const { build: index } = await import("../src/indexer.ts");
  await index(r);
  const db = connect(r);
  const rec = record(db, r, {
    kind: "finding",
    target: "src/pay.ts::pay",
    text: "Multiplies by 100 but callers already pass cents, so amounts are 100x too large.",
    citations: [{ path: "src/pay.ts", start: 3, end: 3, quote: "n * 100" }],
    confidence: 0.7,
    model: "test-model",
  });
  assert.equal(rec.ok, true);
  assert.deepEqual(record(db, r, { kind: "finding", target: "src/pay.ts::pay", text: "Multiplies by 100 but callers already pass cents, so amounts are 100x too large.", citations: [{ path: "src/pay.ts", start: 3, end: 3 }] }), rec, "the same finding twice is stored once");
  db.close();
  const after = await card(r);
  assert.equal(after.findings.length, 1);
  assert.equal(after.findings[0].name, "pay");
  assert.equal(after.lane.lane, before.lane.lane, "findings don't change the lane");
  assert.match(renderCard(after), /Review findings \(inferred\)\n {2}\? {2}pay\(\) Multiplies by 100 .*\(src\/pay\.ts:3 · 70%\)/);
});

test("lane v1 follows docs/LANES.md version 1: the riskiest functions, size and spread capped at one point", async () => {
  const { laneOfV1 } = await import("../src/lanes.ts");
  const base = { codeChanged: true, sourceLines: 0, maxPastFixes: 0, untested: 0, maxCallers: 0, ownerGroups: 1 };
  const fn = (name: string, pastFixes = 0, untestedOrLost = false, callers = 0) => ({ name, pastFixes, untestedOrLost, callers });
  assert.equal(laneOfV1([fn("a")], base).lane, "quick");
  // one fragile function in a small change: careful (riskiest 3 + risky 1): 3 fixes and no tests = 8
  const fragile = laneOfV1([fn("pay", 3, true, 2)], { ...base, sourceLines: 12 });
  assert.equal(laneOfV1([fn("hot", 3, false, 2)], { ...base, sourceLines: 12 }).lane, "normal", "a tested hotspot alone is normal (tuning change 1)");
  assert.deepEqual(fragile.factors, { riskiest: 3, risky: 1, size: 0, spread: 0 });
  assert.equal(fragile.lane, "careful");
  assert.equal(fragile.riskiest!.name, "pay");
  // a broad mechanical change: many safe functions, big and spread: normal, not careful
  const sweep = laneOfV1(Array.from({ length: 40 }, (_, i) => fn(`f${i}`)), { ...base, sourceLines: 5000, ownerGroups: 9 });
  assert.deepEqual(sweep.factors, { riskiest: 0, risky: 0, size: 1, spread: 1 });
  assert.equal(sweep.lane, "normal");
  assert.equal(laneOfV1([fn("x", 9, true, 99)], { ...base, codeChanged: false }).lane, "quick", "no code changed");
});

test("the card points at product code first; tooling and missing docs don't hold a review", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-card-tooling-"));
  git(r, "init", "-q", "-b", "main");
  git(r, "config", "user.email", "t@example.com");
  git(r, "config", "user.name", "Tester");
  write(r, "src/orders.ts", "export function total(xs: number[]) { return xs.length; }\n");
  write(r, "scripts/shots.ts", "export function shoot() { return 1; }\n");
  commit(r, "base");
  await build(r, { history: true });
  write(r, "src/orders.ts", [
    "export function total(xs: number[]) {",
    "  let s = 0;",
    "  for (const x of xs) s += x;",
    "  return s;",
    "}",
    "export function discount(t: number, code: string) {",
    "  if (code === 'HALF') return t / 2;",
    "  if (code === 'TEN') return t - 10;",
    "  return t;",
    "}",
    "",
  ].join("\n"));
  write(r, "scripts/shots.ts", [
    "export function shoot() {",
    "  const a = 1;",
    "  const b = 2;",
    "  const c = 3;",
    "  const d = 4;",
    "  const e = 5;",
    "  return a + b + c + d + e;",
    "}",
    "export function shootAll() { return [shoot(), shoot()]; }",
    "",
  ].join("\n"));
  commit(r, "work");
  const c = await card(r, "HEAD~1..HEAD");
  assert.ok(c.whereToLook.length > 0);
  assert.ok(c.whereToLook[0].path.startsWith("src/"), `app code first: ${c.whereToLook.map((w) => w.path).join(", ")}`);
  assert.ok(!c.fixBeforeReview.some((f) => f.problem === "no doc"), "a missing doc never holds a review");
  assert.ok(!c.fixBeforeReview.some((f) => f.id.startsWith("scripts/")), "tooling gaps only when nothing else changed");
  assert.ok(c.fixBeforeReview.some((f) => f.id === "src/orders.ts::discount" && f.problem === "no tests"));
});
