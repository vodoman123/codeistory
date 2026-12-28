/** A small shop with one endpoint, one agreed requirement and one real test, for tests of what counts as proof. */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../../src/indexer.ts";
import * as R from "../../src/reqs.ts";
import { connect } from "../../src/store.ts";

export const TEST = `import { test } from "node:test";
import assert from "node:assert";
import { deleteItem } from "../src/items.js";
test("R-001/A1 another person's item answers 403", () => {
  assert.equal(deleteItem("bob", "ann-1").status, 403);
});
`;
const REQ = "reqs/shop/R-001-delete.md";
const FILES: Record<string, string> = {
  "package.json": '{"name":"shop","type":"module","dependencies":{"express":"1"}}',
  ".gitignore": "node_modules\n.codeistory\n*.xml\n",
  "src/server.js": `import express from "express";
import { deleteItem } from "./items.js";
const app = express();
app.delete("/items/:id", function removeItem(req, res) {
  const r = deleteItem(req.user, req.params.id);
  res.status(r.status).json(r.body);
});
export default app;
`,
  "src/items.js": `import { check } from "./check.js";
export function deleteItem(user, id) {
  return check(user, id) ? { status: 200, body: { ok: true, id } } : { status: 403, body: { error: "not yours" } };
}
`,
  "src/check.js": 'import { owner } from "./owner.js";\nexport function check(user, id) {\n  return owner(user, id);\n}\n',
  "src/owner.js": 'import { compare } from "./compare.js";\nexport function owner(user, id) {\n  return compare(user, id);\n}\n',
  "src/compare.js": 'import { LIMITS } from "./limits.js";\nexport function compare(user, id) {\n  return id.startsWith(user + "-") && id.length < LIMITS.max;\n}\n',
  "src/limits.js": "export const LIMITS = { max: 40 };\n",
  "src/unrelated.js": "export function hello() {\n  return 1;\n}\n",
  "test/items.test.js": TEST,
  "codeistory.tests.json": JSON.stringify({ suites: [{ root: ".", run: "node --test --test-reporter=junit --test-reporter-destination={junit} {files}" }] }),
  [REQ]: `---
id: R-001
title: Delete your own items
status: proposed
flows:
  - DELETE /items/:id
---
You can delete your own items and nobody else's.

## Acceptance

- **A1** Deleting someone else's item answers 403 and the item stays.
  - verify: test
`,
};

export async function shop() {
  const dir = mkdtempSync(join(tmpdir(), "cis-shop-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const write = (p: string, t: string) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  };
  const edit = (p: string, from: string, to: string) => {
    const t = readFileSync(join(dir, p), "utf8");
    if (!t.includes(from)) throw new Error(`${p} has no ${from}`);
    write(p, t.replace(from, to));
  };
  for (const [p, t] of Object.entries(FILES)) write(p, t);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "Pat");
  const report = join(dir, "out.xml");
  const index = () => build(dir);
  /** Run the tests for real, and leave their report in out.xml. */
  const run = () => {
    try {
      execFileSync("sh", ["-c", `node --test --test-reporter=junit --test-reporter-destination=out.xml test/*.test.js`], { cwd: dir, stdio: "ignore", env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    } catch {} // failing tests: the report says so
  };
  const using = <T>(f: (db: ReturnType<typeof connect>) => T): T => {
    const db = connect(dir);
    const close = () => db.close();
    let r: T;
    try {
      r = f(db);
    } catch (e) {
      close();
      throw e;
    }
    if (r instanceof Promise) return r.finally(close) as T;
    close();
    return r;
  };
  const read = () => using((db) => R.readJunit(dir, [report], db));
  const req = () => using((db) => R.coverage(dir, db).reqs[0]);
  /** A1's state, and what's said about it. */
  const a1 = () => {
    const c = req().criteria[0];
    return { state: c.state, says: c.evidence.map((e) => e.text).join("; ") };
  };
  git("add", "-A");
  await index();
  run();
  read();
  using((db) => R.setStatus(dir, db, "R-001", "confirmed"));
  git("add", "-A");
  git("commit", "-qm", "start");
  return { dir, git, write, edit, index, run, read, using, req, a1, report, REQ };
}
