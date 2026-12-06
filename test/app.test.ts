import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import * as R from "../src/reqs.ts";
import { appData } from "../src/app.ts";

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
].join("\n");
const TESTS = "def test_r001_a1_other_users_item_is_refused():\n    assert True\n";

function repo() {
  const r = mkdtempSync(join(tmpdir(), "cis-app-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  for (const [p, t] of Object.entries({ "app/main.py": ROUTES, "tests/test_items.py": TESTS })) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  return r;
}
const junit = (r: string, fail = false) => {
  const p = join(r, "junit.xml");
  writeFileSync(p, `<testsuite><testcase classname="tests.test_items" name="test_r001_a1_other_users_item_is_refused">${fail ? "<failure/>" : ""}</testcase></testsuite>`);
  return p;
};

test("app: four states; a draft needs you; a failing criterion is broken; changed code re-checks instead of breaking", async () => {
  const r = repo();
  await build(r);
  const db = connect(r);
  const app = R.flowsOfRepo(db)[0].app;
  R.recordDrafts(r, db, app, { reqs: [{ title: "Delete your own items", outcome: "Owners delete their items.", flows: ["DELETE /items/{id}"], criteria: [{ text: "Someone else's item answers 403.", verify: "test", at: ["app/main.py:7-8"] }] }] });
  R.readJunit(r, [junit(r)], db);

  // drafted from code: a person confirms it, even though its test already passes
  let d = await appData(r, db);
  assert.equal(d.reqs[0].state, "needs");
  assert.equal(d.reqs[0].criteria[0].state, "done");
  assert.deepEqual(d.inbox.filter((i) => i.req === "R-001").map((i) => i.kind), ["draft"]);

  R.setStatus(r, db, "R-001", "confirmed");
  d = await appData(r, db);
  assert.equal(d.reqs[0].state, "done");
  assert.equal(d.counts.done, 1);
  assert.equal(d.inbox.filter((i) => i.req === "R-001").length, 0, "nothing to decide");

  // the code changes: the old test result is stale, so it re-checks; it isn't broken
  writeFileSync(join(r, "app/main.py"), ROUTES.replace("Item deleted successfully", "Deleted"));
  await build(r);
  d = await appData(r, db);
  assert.equal(d.reqs[0].state, "progress");
  assert.equal(d.reqs[0].rechecking, true);
  assert.match(d.reqs[0].criteria[0].why, /re-checking/);
  assert.equal(d.inbox.filter((i) => i.group === "broken").length, 0, "a refactor doesn't page anyone");

  // re-proved: done again, silently; failing: broken, and in the inbox
  R.readJunit(r, [junit(r)], db);
  assert.equal((await appData(r, db)).reqs[0].state, "done");
  R.readJunit(r, [junit(r, true)], db);
  d = await appData(r, db);
  assert.equal(d.reqs[0].state, "broken");
  assert.deepEqual(d.inbox.filter((i) => i.group === "broken").map((i) => [i.kind, i.req, i.criterion]), [["failing", "R-001", "A1"]]);
  db.close();
});
