import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import * as R from "../src/reqs.ts";
import { appData } from "../src/app.ts";
import { historyOf } from "../src/history.ts";
import { confirmProved, importView } from "../src/importer.ts";
import { launchReady } from "../src/ready.ts";
import { answer, openFor, questions } from "../src/questions.ts";
import { loadBuild, startQueue, type Build } from "../src/builder.ts";

const MAIN = ["from fastapi import FastAPI", "app = FastAPI()", "", '@app.get("/items")', "def list_items():", "    return items()", "", '@app.get("/users")', "def list_users():", "    return users()", ""].join("\n");

async function repo() {
  const r = mkdtempSync(join(tmpdir(), "cis-end-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", r, ...a], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "Pat");
  for (const [p, t] of Object.entries({ "app/main.py": MAIN, "tests/test_x.py": "def test_r001_a1_lists():\n    assert True\n", ".gitignore": ".codeistory/\n" })) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  await build(r);
  const db = connect(r);
  R.recordDrafts(r, db, R.flowsOfRepo(db)[0].app, {
    reqs: [
      { title: "List your items", outcome: "People see their items.", flows: ["GET /items"], criteria: [{ text: "The list shows your items.", verify: "test", at: ["app/main.py:5-6"] }] },
      { title: "List users", outcome: "Admins see users.", flows: ["GET /users"], criteria: [{ text: "Only admins see the list.", verify: "test", at: ["app/main.py:9-10"] }] },
    ],
  });
  return { r, db, git };
}

test("end state: the requirement page knows its open questions, answers, flow and history; the build waits on questions", async () => {
  const { r, db, git } = await repo();
  git("add", "-A");
  git("commit", "-qm", "drafts");
  R.setStatus(r, db, "R-002", "confirmed");
  git("commit", "-qam", "agree R-002");
  let d = await appData(r, db);
  const r2 = d.reqs.find((x) => x.id === "R-002")!;
  // confirmed, built, and nothing proves its criterion: a question, and the build waits on it
  assert.equal(r2.asks.length, 1);
  assert.match(r2.asks[0].title, /Nothing proves that only admins see the list/);
  assert.equal(openFor(r, db, "R-002").length, 1);
  assert.equal(openFor(r, db, "R-001").length, 0);
  assert.deepEqual(r2.flows.map((f) => [f.name, f.kind, f.bad]), [["GET /users", "route", false]]);

  // answered: the question goes, the answer stays on the requirement
  answer(r, db, r2.asks[0].id, "test");
  d = await appData(r, db);
  const after = d.reqs.find((x) => x.id === "R-002")!;
  assert.equal(after.asks.length, 0);
  assert.equal(openFor(r, db, "R-002").length, 0);
  assert.deepEqual(after.answers.map((a) => [a.choice, a.criterion]), [["Yes, keep it and add a test", "R-002/A1"]]);

  // a failing criterion marks the flow its lines are in
  const j = join(r, ".codeistory", "j.xml");
  mkdirSync(dirname(j), { recursive: true });
  writeFileSync(j, '<testsuite><testcase classname="tests.test_x" name="test_r001_a1_lists"><failure/></testcase></testsuite>');
  R.readJunit(r, [j], db);
  d = await appData(r, db);
  assert.deepEqual(d.reqs.find((x) => x.id === "R-001")!.flows.map((f) => f.bad), [true]);

  // history: drafted, then agreed, by whom; the answer is in it
  const h = historyOf(r, "R-002");
  assert.deepEqual(h.filter((e) => e.ref).map((e) => [e.kind, e.who]), [["agreed", "Pat"], ["drafted", "Pat"]]);
  assert.ok(h.some((e) => e.kind === "answered" && /→ Yes, keep it and add a test \(A1\)/.test(e.text)));
  db.close();
});

test("import: what was found, drafts with their proof, proved drafts confirmed together", async () => {
  const { r, db } = await repo();
  const j = join(r, ".codeistory", "j.xml");
  mkdirSync(dirname(j), { recursive: true });
  writeFileSync(j, '<testsuite><testcase classname="tests.test_x" name="test_r001_a1_lists"/></testsuite>');
  R.readJunit(r, [j], db);
  const v = await importView(r, db, { env: { PATH: "", HOME: "/nonexistent" } });
  assert.deepEqual(v.found.map((f) => f.key), ["code", "tests", "captures", "servers", "trackers", "agent", "monitoring"]);
  assert.equal(v.found.find((f) => f.key === "agent")!.ok, false, "no Claude Code on an empty PATH");
  assert.match(v.found.find((f) => f.key === "agent")!.hint!, /Install Claude Code/);
  assert.deepEqual(v.drafts.map((x) => [x.id, x.proved, x.of]), [["R-001", 1, 1], ["R-002", 0, 1]]);
  assert.deepEqual(v.criteria, { proved: 1, of: 2 });
  assert.deepEqual(v.confirmable, ["R-001"], "fully proved, nobody asked");
  assert.deepEqual(await confirmProved(r, db), ["R-001"]);
  assert.equal(R.loadReqs(r).find((x) => x.id === "R-001")!.status, "confirmed");
  assert.equal(R.loadReqs(r).find((x) => x.id === "R-002")!.status, "inferred", "unproved drafts stay for the owner");
  db.close();
});

test("launch readiness: proved, reported, watched", () => {
  const db = { prepare: () => ({ all: () => [], get: () => undefined }) } as never;
  const req = (id: string, state: string, proved: number, of: number, alarms: { state: string | null }[] = []) => ({ id, state, proved, of, flows: [], alarms });
  let rd = launchReady("/nonexistent", db, [req("R-001", "done", 2, 2), req("R-002", "progress", 1, 3)]);
  assert.equal(rd.ready, false);
  assert.equal(Math.round(rd.share * 100), 60);
  assert.deepEqual(rd.checks.map((c) => [c.key, c.ok]), [["proved", false], ["reported", false], ["watched", false]]);
  assert.match(rd.checks[0].detail, /1 of 2; not yet: R-002/);
  assert.match(rd.checks[2].detail, /none of the 2 has an alarm/);
  rd = launchReady("/nonexistent", db, [req("R-001", "done", 2, 2, [{ state: "firing" }])]);
  assert.match(rd.checks[2].detail, /firing on R-001/);
});

test("build all: one requirement at a time, the next when the one before is done; a failure ends the run", async () => {
  const { r, db } = await repo();
  R.setStatus(r, db, "R-001", "confirmed");
  R.setStatus(r, db, "R-002", "confirmed");
  db.close();
  // fails for R-002 only
  const script = ["#!/bin/sh", 'echo "$2" >> built.txt', `echo '{"type":"result","result":"ok"}'`, 'case "$2" in *R-002*) exit 1;; esac', "exit 0"].join("\n");
  writeFileSync(join(r, "fake-claude"), script);
  chmodSync(join(r, "fake-claude"), 0o755);
  const env = { ...process.env, CIS_CLAUDE: join(r, "fake-claude") };
  const seen: Build[] = [];
  const first = startQueue(r, ["R-001", "R-002", "R-001"], "acceptEdits", (b) => seen.push(JSON.parse(JSON.stringify(b))), env);
  assert.deepEqual(first.queue, ["R-002"], "duplicates dropped; what's left after this one");
  for (let i = 0; i < 100 && !seen.some((b) => b.req === "R-002" && b.status !== "running"); i++) await new Promise((ok) => setTimeout(ok, 50));
  assert.deepEqual(seen.filter((b) => b.status !== "running").map((b) => [b.req, b.status]), [["R-001", "done"], ["R-002", "failed"]]);
  assert.equal(loadBuild(r)!.req, "R-002");
  const { readFileSync } = await import("node:fs");
  assert.deepEqual(readFileSync(join(r, "built.txt"), "utf8").trim().split("\n"), ["/codeistory:build R-001", "/codeistory:build R-002"]);
});
