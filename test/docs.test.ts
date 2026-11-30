/** Docs that may be stale (#17): doc comments and Markdown older than the code they describe. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const { staleDocRows } = await import("../src/docs.ts");
const { buildCard, resolveRange, renderCard } = await import("../src/card.ts");

const T0 = Date.parse("2024-01-01T00:00:00Z") / 1000;
function git(repo: string, args: string[], day?: number) {
  const env = day !== undefined ? { ...process.env, GIT_AUTHOR_DATE: `@${T0 + day * 86400}`, GIT_COMMITTER_DATE: `@${T0 + day * 86400}` } : process.env;
  return execFileSync("git", ["-C", repo, ...args], { stdio: "pipe", env }).toString();
}
function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}
const commit = (r: string, msg: string, day: number) => {
  git(r, ["add", "-A"]);
  git(r, ["commit", "-qm", msg], day);
};

test("a doc older than its code is flagged; a doc updated with it isn't; a removed name is flagged", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-docs-"));
  git(r, ["init", "-q", "-b", "main"]);
  git(r, ["config", "user.email", "t@example.com"]);
  git(r, ["config", "user.name", "Tester"]);
  write(r, "src/pay.ts", "/** Charges once. */\nexport function charge(n) {\n  return n;\n}\n\n/** Refunds. */\nexport function refund(n) {\n  return -n;\n}\n\nexport function legacy() {\n  return 0;\n}\n");
  write(r, "README.md", "# Pay\n\nCall `charge(amount)` to charge.\n\nUse `refund(n)` to refund.\n\nOld: `legacy()`.\n");
  commit(r, "add pay", 0);
  // charge's body changes without its doc or the README; refund changes together with its doc; legacy goes away
  write(r, "src/pay.ts", "/** Charges once. */\nexport function charge(n) {\n  return retry(n, 3);\n}\n\n/** Refunds the full amount. */\nexport function refund(n) {\n  return -Math.abs(n);\n}\n");
  commit(r, "retry charges; fix refunds", 10);

  await build(r, { history: true });
  const db = connect(r);
  const rows = staleDocRows(db);
  db.close();
  const got = rows.map((x) => `${x.kind} ${x.docPath}:${x.docLine} ${x.name}${x.removed ? " removed" : ""}`).sort();
  assert.deepEqual(got, [
    "comment src/pay.ts:1 charge",
    "markdown README.md:3 charge",
    "markdown README.md:5 refund",
    "markdown README.md:7 legacy removed",
  ]);
  // refund's own comment was updated in the same commit as its body: not stale
  assert.ok(!rows.some((x) => x.kind === "comment" && x.name === "refund"));
});

test("the card lists stale docs of the functions a change edits", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-docs-card-"));
  git(r, ["init", "-q", "-b", "main"]);
  git(r, ["config", "user.email", "t@example.com"]);
  git(r, ["config", "user.name", "Tester"]);
  write(r, "src/a.ts", "/** Adds one. */\nexport function inc(n) {\n  return n + 1;\n}\n");
  commit(r, "add inc", 0);
  git(r, ["checkout", "-qb", "feature"]);
  write(r, "src/a.ts", "/** Adds one. */\nexport function inc(n) {\n  return n + 2;\n}\n");
  await build(r);
  const c = await buildCard(r, resolveRange(r));
  assert.ok(c.fixBeforeReview.some((f) => f.name === "inc" && f.problem === "doc may be stale: its doc comment"));
  assert.match(renderCard(c), /inc\(\) doc may be stale: its doc comment/);
});

test("a model's check of a stale doc must quote the doc, and a contradiction must quote the code (#18)", async () => {
  const { record, pending, current } = await import("../src/infer.ts");
  const r = mkdtempSync(join(tmpdir(), "cis-docs-check-"));
  git(r, ["init", "-q", "-b", "main"]);
  git(r, ["config", "user.email", "t@example.com"]);
  git(r, ["config", "user.name", "Tester"]);
  write(r, "src/pay.ts", "/** Charges once, never retries. */\nexport function charge(n) {\n  return n;\n}\n");
  commit(r, "add charge", 0);
  write(r, "src/pay.ts", "/** Charges once, never retries. */\nexport function charge(n) {\n  return retry(n, 3);\n}\n");
  commit(r, "retry charges", 5);
  await build(r);
  const db = connect(r);
  const work = pending(db, r, "doc");
  assert.equal(work.items.length, 1);
  assert.equal(work.items[0].target, "src/pay.ts:1");
  assert.match(work.items[0].code, /Charges once, never retries/);
  assert.match(work.items[0].code, /return retry\(n, 3\)/);

  const noCode = record(db, r, { kind: "doc", target: "src/pay.ts:1", text: "Contradicts: it retries three times.", citations: [{ path: "src/pay.ts", start: 1, end: 1, quote: "never retries" }] });
  assert.match((noCode as any).errors.join(), /cites the code too/);
  const noVerdict = record(db, r, { kind: "doc", target: "src/pay.ts:1", text: "It retries.", citations: [{ path: "src/pay.ts", start: 1, end: 1, quote: "never retries" }] });
  assert.match((noVerdict as any).errors.join(), /starts with "Contradicts:" or "Consistent:"/);
  const ok = record(db, r, {
    kind: "doc",
    target: "src/pay.ts:1",
    text: "Contradicts: the doc says charge() never retries; it retries three times.",
    citations: [{ path: "src/pay.ts", start: 1, end: 1, quote: "never retries" }, { path: "src/pay.ts", start: 3, end: 3, quote: "retry(n, 3)" }],
  });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(pending(db, r, "doc").items.length, 0, "checked: not pending any more");
  assert.match(current(db, "doc", "src/pay.ts:1", r)!.text, /^Contradicts:/);
  db.close();
});

test("doc backtest (#17): a doc fixed after its code changed counts as flagged before the fix; sweeps don't count", async () => {
  const { docBacktest } = await import("../src/docs.ts");
  const r = mkdtempSync(join(tmpdir(), "cis-docs-bt-"));
  git(r, ["init", "-q", "-b", "main"]);
  git(r, ["config", "user.email", "t@example.com"]);
  git(r, ["config", "user.name", "Tester"]);
  const fn = (doc: string, body: string) => `/** ${doc} */\nexport function charge(n) {\n  return ${body};\n}\n\n/** Adds. */\nexport function add(a, b) {\n  return a + b;\n}\n`;
  write(r, "src/pay.ts", fn("Charges once.", "n"));
  commit(r, "add charge", 0);
  write(r, "src/pay.ts", fn("Charges once.", "retry(n)"));
  commit(r, "retry", 1);
  write(r, "src/pay.ts", fn("Charges, retrying on failure.", "retry(n)"));
  commit(r, "fix the doc", 2);
  write(r, "src/pay.ts", fn("Charges, retrying on failure!", "retry(n)").replace("Adds.", "Adds two numbers."));
  commit(r, "doc wording", 3);
  const res = await docBacktest(r);
  assert.equal(res.fixes, 2, "charge's doc fix, and add's");
  assert.equal(res.flagged, 1, "only charge's was flagged before: its code had changed after its doc");
  assert.deepEqual(res.examples.map((e) => e.fid), ["src/pay.ts::charge"]);
});
