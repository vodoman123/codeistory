/** The inferred layer (#37): features per file, summaries per folder, estimates, and retiring on change. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const { pending, record, current } = await import("../src/infer.ts");
const views = await import("../src/views.ts");

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

test("features per file and summaries per folder, with their own citation rules", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-infer-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "src/pay/charge.ts", "export function charge(n) {\n  return gateway(n);\n}\nfunction gateway(n) { return n; }\n");
  write(r, "src/pay/refund.ts", "export function refund(n) {\n  return -n;\n}\n");
  write(r, "src/auth/login.ts", "export function login(u) {\n  return !!u;\n}\n");
  await build(r);
  const db = connect(r);

  const work = pending(db, r, "feature");
  assert.deepEqual(work.items.map((i) => i.target).sort(), ["src/auth/login.ts", "src/pay/charge.ts", "src/pay/refund.ts"]);
  assert.ok(work.estimate.targets === 3 && work.estimate.tokensApprox > 0, "a cost estimate before the first pass");
  assert.match(work.items.find((i) => i.target === "src/pay/charge.ts")!.code, /^\s+1 {2}export function charge/);

  assert.deepEqual(record(db, r, { kind: "feature", target: "src/pay/charge.ts", text: "payments", citations: [{ path: "src/pay/charge.ts", start: 1, end: 2 }] }), { ok: true, id: 1 });
  const wrongFile = record(db, r, { kind: "feature", target: "src/pay/refund.ts", text: "payments", citations: [{ path: "src/pay/charge.ts", start: 1, end: 1 }] });
  assert.equal(wrongFile.ok, false);
  assert.match((wrongFile as any).errors[0], /a feature's citations are in src\/pay\/refund\.ts/);
  assert.deepEqual(pending(db, r, "feature").items.find((i) => i.target === "src/pay/refund.ts")!.context.existing, ["payments"], "names already given are offered for reuse");

  const mod = pending(db, r, "module");
  assert.ok(mod.items.some((i) => i.target === "src/pay"), "folders with two or more source files");
  assert.ok(!mod.items.some((i) => i.target === "src/auth"), "a one-file folder needs no module summary");
  const okMod = record(db, r, { kind: "module", target: "src/pay", text: "Charging and refunding payments.", citations: [{ path: "src/pay/charge.ts", start: 1, end: 1 }, { path: "src/pay/refund.ts", start: 1, end: 1 }] });
  assert.equal(okMod.ok, true);
  const outside = record(db, r, { kind: "module", target: "src/pay", text: "x", citations: [{ path: "src/auth/login.ts", start: 1, end: 1 }] });
  assert.match((outside as any).errors[0], /not a source file under src\/pay/);

  assert.equal(views.fileRows(db).find((f) => f.path === "src/pay/charge.ts")!.feature, "payments", "the map shows the feature");
  db.close();

  // Editing a file retires its feature and its folder's summary; other files keep theirs.
  write(r, "src/pay/refund.ts", "export function refund(n) {\n  return -Math.abs(n);\n}\n");
  await build(r);
  const db2 = connect(r);
  assert.equal(current(db2, "feature", "src/pay/charge.ts")?.text, "payments", "unchanged file keeps its feature");
  assert.equal(current(db2, "module", "src/pay"), null, "a file in the folder changed: the summary is stale");
  db2.close();
});
