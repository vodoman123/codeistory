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

function commit(repo: string, msg: string) {
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", msg);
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

const card = async (r: string, spec?: string) => buildCard(r, resolveRange(r, spec));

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
    ["retry: no tests", "retry: no doc", "pay: no tests", "pay: lost tests: src/pay.test.ts"],
  );

  const text = renderCard(c);
  assert.match(text, /feature \+ working tree vs main/);
  assert.match(text, /\+ src\/retry\.ts\s+retry\(\)\s+new · no tests/);
  assert.match(text, /… 1 more \(--all\)/, "at most three items per list");
  assert.ok(text.split("\n").length <= 14, "about ten lines");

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
