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
import { accept, acceptView, sendBack, wordDiff } from "../src/accept.ts";
import { saveShots, shotsBefore } from "../src/shots.ts";

test("wordDiff: only the words that changed", () => {
  const d = wordDiff("The list shows only your items, newest first.", "The list shows only your items, newest first, with the date each was created.");
  assert.deepEqual(d.filter((w) => w.op !== "=").map((w) => [w.op, w.t]), [["-", "first."], ["+", "first, with the date each was created."]]);
  assert.deepEqual(wordDiff("", "A new one"), [{ t: "A new one", op: "+" }]);
  // written anew: each whole, not a scatter of the words they share
  const [was, now] = ["Hours not used in a month are gone at the end of it, whatever was left before.", "A new month starts with the plan's hours and those left from the month before; older ones are gone."];
  assert.deepEqual(wordDiff(was, now), [{ t: was, op: "-" }, { t: now, op: "+" }]);
});

const ROUTES = ['from fastapi import FastAPI', "app = FastAPI()", "", '@app.get("/items")', "def list_items():", "    return items()", ""].join("\n");
const junit = (r: string, fail = false) => {
  const p = join(r, ".codeistory", "j.xml");
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `<testsuite><testcase classname="tests.test_items" name="test_r001_a1_lists_items">${fail ? "<failure/>" : ""}</testcase><testcase classname="tests.test_items" name="test_r001_a2_shows_created_date"/></testsuite>`);
  return p;
};

test("accept: a changed requirement, built and proved, waits for a person; the review shows the word diff and the before/after; send back, then accept", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-accept-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", r, ...a], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  for (const [p, t] of Object.entries({ "app/main.py": ROUTES, "tests/test_items.py": "def test_r001_a1_lists_items():\n    assert True\n\ndef test_r001_a2_shows_created_date():\n    assert True\n" })) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  writeFileSync(join(r, ".gitignore"), ".codeistory/\n");
  await build(r);
  let db = connect(r);
  const app = R.flowsOfRepo(db)[0].app;
  R.recordDrafts(r, db, app, { reqs: [{ title: "List your items", outcome: "People see their items.", flows: ["GET /items"], criteria: [{ text: "The list shows your items, newest first.", verify: "test", at: ["app/main.py:5-6"] }] }] });
  R.setStatus(r, db, "R-001", "confirmed");
  // what the running app showed on main
  saveShots(r, []);
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  saveShots(r, [{ app, label: "GET /items", path: "app/main.py", kind: "api", url: "http://localhost:8000/items", at: "2026-12-01T00:00:00Z", ok: true, status: 200, ms: 5, body: '[{"title":"Milk"}]' }]);

  // on a branch: the criterion changes, one is added, and the code is built
  git("checkout", "-q", "-b", "created-date");
  const req = R.loadReqs(r)[0];
  R.editReq(r, "R-001", { criteria: [{ ...req.criteria[0], text: "The list shows your items, newest first, with the date each was created.", verify: "api" }, { id: "A2", text: "Each item shows when it was created.", verify: "test", at: [], tests: [] }] });
  writeFileSync(join(r, "app/main.py"), ROUTES.replace("return items()", "return with_dates(items())"));
  writeFileSync(join(r, "tests/test_items.py"), "def test_r001_a1_lists_items():\n    assert dates\n\ndef test_r001_a2_shows_created_date():\n    assert True\n");
  git("commit", "-qam", "dates");
  await build(r);
  db.close();
  db = connect(r);
  saveShots(r, [{ app, label: "GET /items", path: "app/main.py", kind: "api", url: "http://localhost:8000/items", at: "2026-12-02T00:00:00Z", ok: true, status: 200, ms: 5, body: '[{"title":"Milk","created":"2026-12-02"}]' }]);
  assert.equal(shotsBefore(r, git("merge-base", "HEAD", "main").trim()).length, 1, "main's capture was kept");

  // not proved yet: the agent's work, not a person's
  let d = await appData(r, db);
  assert.equal(d.reqs[0].state, "progress");
  R.readJunit(r, [junit(r)], db);
  d = await appData(r, db);
  // A1 verifies by api now: the capture plus its test
  const a1 = d.reqs[0].criteria[0];
  assert.ok(a1.proof.some((p) => p.kind === "response"));

  const v = await acceptView(r, db, "R-001");
  assert.deepEqual(v.changed.map((c) => [c.id, c.kind]), [["A1", "changed"], ["A2", "added"]]);
  assert.ok(v.changed[0].words.some((w) => w.op === "+" && /with the date each was created/.test(w.t)));
  assert.deepEqual(v.changed[0].before.map((p) => (p.kind === "response" ? p.body : null)), ['[{"title":"Milk"}]'], "before: main's response, from the kept capture");

  // every criterion proved: it waits in the inbox for a person
  assert.equal(d.reqs[0].proved, 2, JSON.stringify(d.reqs[0].criteria.map((c) => [c.id, c.state, c.why])));
  assert.equal(d.reqs[0].state, "needs");
  assert.ok(d.inbox.some((i) => i.kind === "accept" && i.req === "R-001"));

  // send back: kept on the requirement for the agent, and it stops waiting until the code changes
  sendBack(r, db, "R-001", "Show the date as 'Dec 2', not ISO");
  assert.match(R.loadReqs(r)[0].notes, /Sent back on \d{4}-\d\d-\d\d: Show the date as 'Dec 2', not ISO/);
  d = await appData(r, db);
  assert.match(d.reqs[0].why, /^sent back: Show the date/);
  assert.ok(!d.inbox.some((i) => i.kind === "accept"));
  writeFileSync(join(r, "app/main.py"), ROUTES.replace("return items()", "return with_short_dates(items())"));
  await build(r);
  R.readJunit(r, [junit(r)], db);
  d = await appData(r, db);
  assert.doesNotMatch(d.reqs[0].why, /sent back/, "the code changed: the agent acted on it");

  // accept: confirmed against the code as it is
  accept(r, db, "R-001");
  assert.equal(R.loadReqs(r)[0].status, "confirmed");
  db.close();
});
