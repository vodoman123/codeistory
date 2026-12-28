/** Would a test notice? (src/noticed.ts) */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { e2eFlow, renderE2E, type FlowStart } from "../src/e2e.ts";
import { build } from "../src/indexer.ts";
import { decisions, flipped, noticed, renderNoticed } from "../src/noticed.ts";
import { initParsers } from "../src/parse.ts";
import { connect } from "../src/store.ts";

await initParsers();

async function repo(files: Record<string, string>) {
  const r = mkdtempSync(join(tmpdir(), "cis-noticed-test-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  await build(r);
  return r;
}

const PRICE = `export function price(n, member) {
  if (n < 0) throw new Error("no");
  const off = member ? 10 : 0;
  while (n > 1000) n = n > 5000 ? 5000 : 1000;
  return n - off;
}
`;
// runs everything, but never looks at what the member pays
const CHECK = `import { price } from "./price.mjs";
import { existsSync } from "node:fs";
let threw = false;
try { price(-1, false) } catch { threw = true }
if (!threw) process.exit(1);
price(50, true); price(50, false);
if (price(2000, false) > 1000) process.exit(1);
`;

test("noticed: finds the decision every test runs and none checks, and leaves the repo alone", async () => {
  const r = await repo({ "price.mjs": PRICE, "check.mjs": CHECK });
  const db = connect(r);
  const said: string[] = [];
  const rep = await noticed(r, db, "price", { test: "node check.mjs", patience: 1500, say: (s) => said.push(s) });
  assert.deepEqual(rep.results.map((d) => [d.text, d.outcome]), [["n < 0", "noticed"], ["member", "not noticed"], ["n > 5000", "hung"]]);
  assert.ok(rep.reliable);
  assert.match(renderNoticed(rep), /No test notices[^]*price\.mjs:3 {2}member[^]*2 of 3 noticed \(1 by never finishing\)/);
  assert.equal(readFileSync(join(r, "price.mjs"), "utf8"), PRICE);

  // it shows on the flow, until the function changes
  const start: FlowStart = { app: "", kind: "function", label: "price()", path: "price.mjs", line: 1, targetId: "price.mjs::price", span: null, module: false };
  const mark = /✗ no test notices if `member` goes the other way/;
  const flow = async () => renderE2E((await e2eFlow(r, db, start, 0))!);
  const before = await flow();
  assert.match(before, mark);
  assert.match(before, /1 decision no test would miss/);
  db.close();
  writeFileSync(join(r, "price.mjs"), PRICE.replace("n - off", "n + off"));
  await build(r);
  const again = connect(r);
  assert.doesNotMatch(renderE2E((await e2eFlow(r, again, start, 0))!), /no test notices/);
  again.close();
});

test("noticed: says so when the tests fail already, don't use the file, or pass by chance", async () => {
  const r = await repo({ "price.mjs": PRICE, "check.mjs": CHECK, "elsewhere.mjs": "process.exit(0)\n", "once.mjs": `import { existsSync, writeFileSync } from "node:fs"; await import("./price.mjs"); const n = existsSync("n") ? 1 : 0; if (existsSync("m")) process.exit(1); if (n) writeFileSync("m", ""); writeFileSync("n", "");\n` });
  const db = connect(r);
  await assert.rejects(noticed(r, db, "price", { test: "echo nope; exit 1" }), /don't pass in a copy[^]*nope/);
  await assert.rejects(noticed(r, db, "price", { test: "node elsewhere.mjs" }), /don't use this copy/);
  await assert.rejects(noticed(r, db, "nothing", { test: "true" }), /no function or file/);
  const rep = await noticed(r, db, "price", { test: "node once.mjs", limit: 1 });
  assert.equal(rep.reliable, false);
  assert.equal(rep.left, 2);
  assert.match(renderNoticed(rep), /Don't rely on this/);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM noticed").get() as { n: number }).n, 0);
  assert.ok(!existsSync(join(r, "n")), "tests run in the copy");
  db.close();
});

test("noticed: which conditions can be turned round, in each language", () => {
  const all = [{ id: "f", start: 1, end: 99 }];
  const go = (path: string, src: string) => {
    const { found, skipped } = decisions(path, src, all);
    return { out: found.map((d) => flipped(src, d).split("\n")[d.line - 1].trim()), skipped };
  };
  assert.deepEqual(go("a.py", "def f(a, b):\n    if a or b:\n        g()\n    elif not b:\n        h()\n    return 1 if a else 2\n").out, ["if (not (a or b)):", "elif (not (not b)):", "return 1 if (not (a)) else 2"]);
  assert.deepEqual(go("a.ts", "function f(a) {\n  if (a > 1) g();\n  return a ? 1 : 2;\n}\n").out, ["if ((!(a > 1))) g();", "return (!(a)) ? 1 : 2;"]);
  assert.deepEqual(go("a.kt", "fun f(a: Int): Int {\n  if (a > 1 && b) g()\n  return if (a == 2) 1 else 2\n}\n").out, ["if ((!(a > 1 && b))) g()", "return if ((!(a == 2))) 1 else 2"]);
  // what's returned can be the rule itself; a value isn't turned round
  assert.deepEqual(go("b.ts", "const late = (d) => d.day > last && !d.done;\nfunction f(a, b) {\n  if (b) return a || b;\n  return (a.kind === 1);\n}\nconst g = (a) => a.name;\n").out, ["const late = (d) => (!(d.day > last && !d.done));", "if ((!(b))) return a || b;", "return (!((a.kind === 1)));"]);
  assert.deepEqual(go("b.py", "def f(a, b):\n    return a > b and not b\n\ndef g(a, b):\n    return a or b\n").out, ["return (not (a > b and not b))"]);
  const swift = go("a.swift", "func f(a: Int?) {\n  if a == 1 { g() }\n  if let b = a { g() }\n  guard ok else { return }\n  if ok, a == 2 { g() }\n  if #available(iOS 17, *) { g() }\n  if case .some = a { g() }\n}\n");
  assert.deepEqual(swift.out, ["if (!(a == 1)) { g() }", "guard (!(ok)) else { return }"]);
  assert.equal(swift.skipped, 4);
});
