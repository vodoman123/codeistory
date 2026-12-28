import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import * as R from "../src/reqs.ts";

const MAIN = ['from fastapi import FastAPI', "app = FastAPI()", "", '@app.get("/items")', "def list_items():", "    return 1", "", '@app.get("/users")', "def list_users():", "    return 2", ""].join("\n");
const junit = (r: string, names: string[], fail: string[] = []) => {
  const p = join(r, "j.xml");
  writeFileSync(p, `<testsuite>${names.map((n) => `<testcase classname="tests.test_x" name="${n}">${fail.includes(n) ? "<failure/>" : ""}</testcase>`).join("")}</testsuite>`);
  return p;
};

test("test results: a partial run keeps the others; an edit elsewhere doesn't make them stale; a reworded criterion needs its test again", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-results-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  const files: Record<string, string> = { "app/main.py": MAIN, "app/other.py": "def helper():\n    return 3\n", "tests/test_x.py": "def test_r001_a1_items():\n    assert True\n\ndef test_r002_a1_users():\n    assert True\n" };
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  await build(r);
  const db = connect(r);
  const app = R.flowsOfRepo(db)[0].app;
  R.recordDrafts(r, db, app, {
    reqs: [
      { title: "Items", outcome: "List items.", flows: ["GET /items"], criteria: [{ text: "Lists items.", verify: "test", at: ["app/main.py:5-6"] }] },
      { title: "Users", outcome: "List users.", flows: ["GET /users"], criteria: [{ text: "Lists users.", verify: "test", at: ["app/main.py:9-10"] }] },
    ],
  });
  const state = () => R.coverage(r, db).reqs.map((x) => `${x.id}:${x.criteria[0].state}`);
  R.readJunit(r, [junit(r, ["test_r001_a1_items", "test_r002_a1_users"])], db);
  assert.deepEqual(state(), ["R-001:verified", "R-002:verified"]);

  // a re-check that runs one test keeps the other's result
  R.readJunit(r, [junit(r, ["test_r001_a1_items"])], db);
  assert.deepEqual(state(), ["R-001:verified", "R-002:verified"]);

  // an edit to a file neither flow runs through: nothing goes stale
  writeFileSync(join(r, "app/other.py"), "def helper():\n    return 4\n");
  await build(r);
  assert.deepEqual(state(), ["R-001:verified", "R-002:verified"]);
  // an edit to their file: both re-check until they run again
  writeFileSync(join(r, "app/main.py"), MAIN.replace("return 1", "return 10"));
  await build(r);
  assert.deepEqual(state(), ["R-001:unverified", "R-002:unverified"]);
  R.readJunit(r, [junit(r, ["test_r001_a1_items", "test_r002_a1_users"])], db);
  assert.deepEqual(state(), ["R-001:verified", "R-002:verified"]);

  // reworded: the earlier pass proved the old words
  const items = R.loadReqs(r)[0];
  R.editReq(r, "R-001", { criteria: [{ ...items.criteria[0], text: "Lists items, newest first." }] });
  const c = R.coverage(r, db).reqs[0].criteria[0];
  assert.equal(c.state, "unverified");
  assert.match(c.evidence[0].text, /before the criterion was reworded/);
  R.readJunit(r, [junit(r, ["test_r001_a1_items"])], db);
  assert.deepEqual(state(), ["R-001:verified", "R-002:verified"]);
  db.close();
});
