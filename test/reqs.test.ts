import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import * as R from "../src/reqs.ts";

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
const TESTS = [
  "def test_r001_a1_other_users_item_is_refused():",
  "    assert True",
  "",
  "def test_delete_item():",
  "    assert True",
  "",
].join("\n");

function repo() {
  const r = mkdtempSync(join(tmpdir(), "cis-reqs-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  for (const [p, t] of Object.entries({ "app/main.py": ROUTES, "tests/test_items.py": TESTS })) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  return r;
}
const junit = (r: string, failing: string[] = []) => {
  const p = join(r, "junit.xml");
  writeFileSync(p, `<testsuite>${["test_r001_a1_other_users_item_is_refused", "test_delete_item"].map((n) => `<testcase classname="tests.test_items" name="${n}">${failing.includes(n) ? "<failure/>" : ""}</testcase>`).join("")}</testsuite>`);
  return p;
};

test("reqs: the file format round-trips; IDs are found in test names however they're written", () => {
  const r: R.Req = { id: "R-001", title: "Delete your own items", status: "proposed", app: "app", flows: ["DELETE /items/{id}"], metric: null, confirmed: null, outcome: "Owners delete their items.", why: "", notes: "", criteria: [{ id: "A1", text: "Someone else's item answers 403.", verify: "test", at: ["app/main.py:7-8"], tests: ["tests/test_items.py::test_delete_item"] }], path: "reqs/app/R-001-x.md", source: null, url: null, trackerStatus: null, epic: null, synced: null };
  assert.deepEqual(R.parseReq(R.renderReq(r), r.path), r);
  assert.deepEqual(R.idsIn("test_r001_a1_refused"), ["R-001/A1"]);
  assert.deepEqual(R.idsIn('it("R-012/A3 shows the page")'), ["R-012/A3"]);
  assert.deepEqual(R.idsIn("R-012 every criterion"), ["R-012"]);
  assert.deepEqual(R.idsIn("error1234a1x and colour"), []);
});

test("reqs: drafts must cite their flows; tests, results, confirmation, drift, edits and verdicts", async () => {
  const r = repo();
  await build(r);
  const db = connect(r);
  const app = R.flowsOfRepo(db)[0].app;
  const crit = (at: string) => ({ text: "Deleting someone else's item answers 403 and keeps it.", verify: "test", at: [at] });
  // a citation outside the flow's functions is refused, and nothing is written
  const bad = R.recordDrafts(r, db, app, { reqs: [{ title: "Delete your own items", outcome: "Owners delete their items.", flows: ["DELETE /items/{id}"], criteria: [crit("app/main.py:1-2")] }] });
  assert.match(bad.errors.join(), /isn't inside a function on its flows/);
  assert.equal(R.loadReqs(r).length, 0);
  const ok = R.recordDrafts(r, db, app, { reqs: [{ title: "Delete your own items", outcome: "Owners delete their items.", flows: ["DELETE /items/{id}"], criteria: [crit("app/main.py:7-8"), { text: "The answer says it was deleted.", verify: "code", at: ["app/main.py:10"] }] }] });
  assert.deepEqual(ok.errors, []);
  let cov = R.coverage(r, db);
  assert.equal(cov.reqs[0].status, "inferred");
  assert.equal(cov.totals.covered, 0, "drafts don't cover flows until people confirm them");
  assert.match(cov.reqs[0].criteria[0].evidence[0].text, /test_r001_a1_other_users_item_is_refused \(no result yet\)/);

  // test results decide test criteria
  R.readJunit(r, [junit(r, ["test_r001_a1_other_users_item_is_refused"])], db);
  assert.equal(R.coverage(r, db).reqs[0].criteria[0].state, "failing");
  R.readJunit(r, [junit(r)], db);
  assert.equal(R.coverage(r, db).reqs[0].criteria[0].state, "verified");

  // a model's verdict on the code: quotes are checked; it holds until the code changes
  const v = R.recordVerdicts(r, db, { verdicts: [{ req: "R-001", criterion: "A2", verdict: "pass", reason: "It says so.", citations: [{ path: "app/main.py", start: 10, end: 10, quote: "Item removed" }] }] });
  assert.match(v.errors.join(), /quote isn't in/);
  R.recordVerdicts(r, db, { verdicts: [{ req: "R-001", criterion: "A2", verdict: "pass", reason: "It answers that it was deleted.", citations: [{ path: "app/main.py", start: 10, end: 10, quote: "Item deleted successfully" }] }] });
  cov = R.coverage(r, db);
  assert.deepEqual([cov.reqs[0].criteria[1].state, cov.reqs[0].criteria[1].modelOnly], ["unverified", true], "a reading alone isn't proof");

  // confirming covers the flow and records the code; changing the code afterwards is drift
  R.setStatus(r, db, "R-001", "confirmed");
  cov = R.coverage(r, db);
  assert.equal(cov.totals.covered, 1);
  assert.equal(cov.reqs[0].drift, false);
  writeFileSync(join(r, "app/main.py"), ROUTES.replace("Item deleted successfully", "Deleted"));
  await build(r);
  cov = R.coverage(r, db);
  assert.equal(cov.reqs[0].drift, true, "its flow's code changed after it was confirmed");
  assert.equal(cov.reqs[0].criteria[1].modelOnly, false, "the verdict was for the old code");
  assert.match(cov.reqs[0].criteria[0].evidence[0].text, /before app\/main\.py changed/, "test results are for the old code too");

  // editing what was agreed marks it changed: the code must follow
  R.editReq(r, "R-001", { criteria: [...R.loadReqs(r)[0].criteria, { id: "A3", text: "Titles can't be blank.", verify: "test", at: [], tests: [] }] });
  const after = R.loadReqs(r)[0];
  assert.equal(after.status, "changed");
  assert.match(readFileSync(join(r, after.path), "utf8"), /\*\*A3\*\* Titles can't be blank\./);
  db.close();
});
