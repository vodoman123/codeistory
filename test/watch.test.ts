import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import * as R from "../src/reqs.ts";
import { appData } from "../src/app.ts";
import { shop } from "./helpers/shop.ts";
import { nodeTest, recheck, renderRecheck, runTests, suites, testsFor } from "../src/watch.ts";

const ROUTES = [
  "from fastapi import FastAPI, HTTPException",
  "app = FastAPI()",
  "",
  '@app.delete("/items/{id}")',
  "def delete_item(id: int, user: str):",
  "    item = find(id)",
  "    if item.owner != user:",
  '        raise HTTPException(status_code=403, detail="Not enough permissions")',
  "    remove(item)",
  '    return {"message": "Item deleted successfully"}',
  "",
  '@app.get("/health")',
  "def health():",
  '    return {"ok": True}',
  "",
].join("\n");
// a stand-in test runner: the test passes while the route still refuses other people's items
const RUNNER = [
  'junit="$1"; shift',
  'if grep -q "status_code=403" app/main.py; then fail=""; else fail="<failure/>"; fi',
  'echo "<testsuite><testcase classname=\\"tests.test_items\\" name=\\"test_r001_a1_other_users_item_is_refused\\">$fail</testcase></testsuite>" > "$junit"',
  'echo "$@" > .codeistory/ran.txt',
].join("\n");

function repo() {
  const r = mkdtempSync(join(tmpdir(), "cis-watch-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  const files: Record<string, string> = {
    "app/main.py": ROUTES,
    "tests/test_items.py": "def test_r001_a1_other_users_item_is_refused():\n    assert True\n",
    "run-tests.sh": RUNNER,
    "codeistory.tests.json": JSON.stringify({ suites: [{ root: ".", run: "sh run-tests.sh {junit} {files} -k {names}" }] }),
  };
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  return r;
}

test("watch: a save re-runs only the tests behind the criteria it touches; a regression is caught and named in the inbox", async () => {
  const r = repo();
  await build(r);
  let db = connect(r);
  const app = R.flowsOfRepo(db)[0].app;
  R.recordDrafts(r, db, app, { reqs: [{ title: "Delete your own items", outcome: "Owners delete their items.", flows: ["DELETE /items/{id}"], criteria: [{ text: "Someone else's item answers 403.", verify: "test", at: ["app/main.py:7-8"] }] }] });
  R.setStatus(r, db, "R-001", "confirmed");
  assert.deepEqual(suites(r, ["tests/test_items.py"]).map((s) => s.kind), ["custom"]);
  assert.deepEqual(testsFor(r, db, ["R-001"]), [{ file: "tests/test_items.py", name: "test_r001_a1_other_users_item_is_refused" }]);
  db.close();

  // the first save proves it
  let res = await recheck(r, ["app/main.py"]);
  assert.equal(res.ran, 1);
  assert.deepEqual(res.changes.map((c) => [c.req, c.criterion, c.from, c.to]), [["R-001", "A1", "progress", "done"]]);
  assert.match(execFileSync("cat", [join(r, ".codeistory/ran.txt")], { encoding: "utf8" }), /tests\/test_items\.py -k test_r001_a1_other_users_item_is_refused/);

  // an edit that drops the check: caught, and the inbox says which edit
  writeFileSync(join(r, "app/main.py"), ROUTES.replace('        raise HTTPException(status_code=403, detail="Not enough permissions")', "        pass"));
  res = await recheck(r, ["app/main.py"]);
  assert.deepEqual(res.changes.map((c) => [c.req, c.criterion, c.to]), [["R-001", "A1", "broken"]]);
  assert.match(renderRecheck(res), /✗ broke\s+R-001 A1/);
  db = connect(r);
  const d = await appData(r, db);
  db.close();
  assert.match(d.inbox.find((i) => i.group === "broken")!.sub, /^caught after your edit to app\/main\.py/);

  // an edit nowhere near it runs nothing
  writeFileSync(join(r, "README.md"), "notes\n");
  res = await recheck(r, ["README.md"]);
  assert.equal(res.ran, 0);
  assert.deepEqual(res.changes, []);

  // put back: proved again
  writeFileSync(join(r, "app/main.py"), ROUTES);
  res = await recheck(r, ["app/main.py"]);
  assert.deepEqual(res.changes.map((c) => [c.criterion, c.to]), [["A1", "done"]]);
});

test("watch: Node's own runner is found from the test itself, with the package's options, and runs just what it's asked", async () => {
  assert.equal(nodeTest("node --test", "bin"), "node --test");
  assert.equal(nodeTest("tsc && NODE_ENV=test node --import ./setup.js --test --test-concurrency=1 --test-reporter spec --test-name-pattern=x 'test/*.js'", "bin"), "NODE_ENV=test node --import ./setup.js --test-concurrency=1 --test");
  assert.equal(nodeTest("tsx --test", "/x"), "'/x/tsx' --test");
  assert.equal(nodeTest("jest", "bin"), "node --test");

  const s = await shop();
  rmSync(join(s.dir, "codeistory.tests.json"));
  s.edit("test/items.test.js", 'test("R-001/A1', 'test("fails, and isn\'t asked for", () => assert.fail());\ntest("R-001/A1');
  await s.index();
  assert.deepEqual(suites(s.dir, ["test/items.test.js"]).map((x) => x.kind), ["node"]);
  const res = await s.using((db) => runTests(s.dir, db, testsFor(s.dir, db, ["R-001"])));
  assert.deepEqual([res.ran, res.note, res.results.map((x) => x.status)], [1, null, ["pass"]]);
  assert.equal(s.a1().state, "verified", s.a1().says);
});
