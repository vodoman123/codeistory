/** Charts stay valid as long as the code they draw does, and a team shares what models wrote (codeistory-ai.jsonl). */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const { record, current } = await import("../src/infer.ts");
const { exportAI, importAI } = await import("../src/share.ts");

const git = (r: string, ...a: string[]) => execFileSync("git", ["-C", r, ...a], { stdio: "pipe" }).toString();
const write = (r: string, rel: string, text: string) => {
  mkdirSync(dirname(join(r, rel)), { recursive: true });
  writeFileSync(join(r, rel), text);
};
const PAY = "export function pay(order) {\n  if (!order.total) throw new Error('empty');\n  return charge(order.total);\n}\n";
const CHARGE = (n: number) => `export function charge(amount) {\n  return amount * ${n};\n}\n`;

async function fixture() {
  const r = mkdtempSync(join(tmpdir(), "cis-share-"));
  git(r, "init", "-q", "-b", "main");
  git(r, "config", "user.email", "t@example.com");
  git(r, "config", "user.name", "Tester");
  write(r, "package.json", JSON.stringify({ name: "shop", dependencies: { express: "4" } }));
  write(r, "src/server.ts", "import { pay } from './pay';\napp.post('/pay', (req, res) => {\n  res.json(pay(req.body));\n});\n");
  write(r, "src/pay.ts", "import { charge } from './charge';\n" + PAY);
  write(r, "src/charge.ts", CHARGE(1));
  git(r, "add", "-A");
  git(r, "commit", "-qm", "shop");
  await build(r);
  return r;
}

// Goes into pay() (cites its lines); charge() stays a closed box, cited only at its call.
const CHART = {
  summary: "Charges an order.",
  steps: [
    { k: "step", text: "Pay for the order", at: "src/server.ts:3", detail: [
      { k: "decision", text: "Nothing to pay?", at: "src/pay.ts:3", yes: [{ k: "end", bad: true, text: "Stop: empty order", at: "src/pay.ts:3" }] },
      { k: "end", text: "Charge the card and hand back the result", at: "src/pay.ts:4", fn: "src/charge.ts::charge" },
    ] },
    { k: "end", text: "Send back the result", at: "src/server.ts:4" },
  ],
};
const T = (db: any) => `entry:${(db.prepare("SELECT app FROM entries WHERE label = 'POST /pay'").get() as { app: string }).app}:POST /pay`;

test("a chart stays valid until the code it draws changes; its lines follow that code", async () => {
  const r = await fixture();
  let db = connect(r);
  const target = T(db);
  const ok = record(db, r, { kind: "chart", target, text: JSON.stringify(CHART), citations: [] });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  db.close();

  // a closed box's code changes: not what the chart draws
  write(r, "src/charge.ts", CHARGE(2));
  await build(r);
  db = connect(r);
  assert.ok(current(db, "chart", target, r), "a change past a closed box doesn't make it stale");
  db.close();

  // code added above pay(): same code, new lines; the chart's lines move with it
  write(r, "src/pay.ts", "import { charge } from './charge';\n// one\n// two\n" + PAY);
  await build(r);
  db = connect(r);
  const moved = JSON.parse(current(db, "chart", target, r)!.text);
  assert.equal(moved.steps[0].detail[0].at, "src/pay.ts:5", "shifted by the two new lines");
  assert.equal(moved.steps[0].at, "src/server.ts:3", "the entry's own lines didn't move");
  db.close();

  // the drawn code changes: stale
  write(r, "src/pay.ts", "import { charge } from './charge';\n// one\n// two\n" + PAY.replace("'empty'", "'nothing to pay'"));
  await build(r);
  db = connect(r);
  assert.equal(current(db, "chart", target, r), null);
  db.close();
});

test("shared results: export what's valid, import into a fresh clone, checked; tampering and stale code are refused", async () => {
  const r = await fixture();
  let db = connect(r);
  const target = T(db);
  assert.equal(record(db, r, { kind: "chart", target, text: JSON.stringify(CHART), citations: [] }).ok, true);
  assert.equal(record(db, r, { kind: "summary", target: "src/charge.ts::charge", text: "Charges an amount.", citations: [{ path: "src/charge.ts", start: 1, end: 3 }] }).ok, true);
  const out = exportAI(r, db);
  db.close();
  assert.equal(out.written, 2);
  const shared = readFileSync(out.file, "utf8");
  git(r, "add", "-A");
  git(r, "commit", "-qm", "share AI results");

  // a teammate clones and indexes: the results arrive, checked, with no model run
  const c = mkdtempSync(join(tmpdir(), "cis-share-clone-"));
  execFileSync("git", ["clone", "-q", r, c]);
  const stats = await build(c);
  assert.deepEqual(stats.shared, { imported: 2, known: 0, stale: 0, rejected: 0 });
  db = connect(c);
  assert.ok(current(db, "chart", T(db), c));
  assert.equal(current(db, "summary", "src/charge.ts::charge", c)!.text, "Charges an amount.");
  db.close();

  // a tampered line (a box citing a line that isn't a decision) is refused by the same checks
  const d = mkdtempSync(join(tmpdir(), "cis-share-bad-"));
  execFileSync("git", ["clone", "-q", r, d]);
  const bad = shared.split("\n").map((l) => (l.includes('"chart"') ? l.replace('\\"at\\":\\"src/pay.ts:3\\",\\"yes', '\\"at\\":\\"src/pay.ts:4\\",\\"yes') : l)).join("\n");
  writeFileSync(join(d, "codeistory-ai.jsonl"), bad);
  const s2 = await build(d);
  assert.equal(s2.shared!.rejected, 1, "the forged decision doesn't pass");

  // made for older code: dropped, not stored against the new code
  const e = mkdtempSync(join(tmpdir(), "cis-share-stale-"));
  execFileSync("git", ["clone", "-q", r, e]);
  write(e, "src/charge.ts", CHARGE(3));
  const s3 = await build(e);
  assert.equal(s3.shared!.stale, 1, "charge() changed: its summary is stale");
  assert.equal(s3.shared!.imported, 1, "the chart doesn't draw charge(), so it still applies");
});
