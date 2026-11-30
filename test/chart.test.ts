/** Model-drawn flowcharts (inference kind "chart"): the model picks what matters, code checks it's real and complete. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { before, test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const { initParsers } = await import("../src/parse.ts");
const { record, pending, current } = await import("../src/infer.ts");
const { buildView } = await import("../src/viewer.ts");

const write = (r: string, rel: string, text: string) => {
  mkdirSync(dirname(join(r, rel)), { recursive: true });
  writeFileSync(join(r, rel), text);
};

let repo = "";
before(async () => {
  await initParsers();
  repo = mkdtempSync(join(tmpdir(), "cis-chart-"));
  execFileSync("git", ["-C", repo, "init", "-q", "-b", "main"]);
  write(repo, "app/__init__.py", "");
  write(repo, "app/crud.py", "def create_user(session, user_in):\n    session.add(user_in)\n    return user_in\n");
  write(
    repo,
    "app/routes.py",
    [
      "from fastapi import APIRouter",
      "from app import crud",
      "router = APIRouter()",
      "",
      "@router.post('/signup')",
      "def create_user(session, user_in, json: bool = False):",
      "    if user_in.email in BANNED:",
      "        raise HTTPException(status_code=403)",
      "    user = crud.create_user(session, user_in)",
      "    if json:",
      "        return {'id': user.id}",
      "    return user",
      "",
    ].join("\n"),
  );
  await build(repo);
});

const chartOf = (o: object) => JSON.stringify(o);
const good = {
  summary: "Creates an account unless the email is banned.",
  steps: [
    { k: "decision", text: "Email banned?", at: "app/routes.py:7", yes: [{ k: "end", bad: true, text: "Stop: not allowed (403)", at: "app/routes.py:8" }] },
    { k: "step", text: "Save the new user", at: "app/routes.py:9", fn: "app/crud.py::create_user" },
    { k: "end", text: "Send back the user", at: "app/routes.py:11-12" },
  ],
  hidden: [{ what: "JSON or object response", at: "app/routes.py:10" }],
};

test("a module call resolves inside that module, not to a same-named function in this file", async () => {
  const db = connect(repo);
  const work = pending(db, repo, "chart");
  db.close();
  const item = (work.items as any[]).find((i) => i.target.endsWith("POST /signup"));
  assert.ok(item, JSON.stringify(work.items.map((i: any) => i.target)));
  assert.match(item.outline, /▾ create_user\s+app\/crud\.py:1-3\s+fn=app\/crud\.py::create_user/, "crud.create_user is crud.py's, not the route's own create_user");
});

test("a chart that cites real lines and accounts for every decision and exit is stored and shown", async () => {
  const db = connect(repo);
  const target = (pending(db, repo, "chart").items as any[]).find((i) => i.target.endsWith("POST /signup")).target;
  const res = record(db, repo, { kind: "chart", target, text: chartOf(good), model: "test-model" });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(current(db, "chart", target, repo));
  const page = await buildView(repo, db);
  db.close();
  const data = JSON.parse(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/.exec(page.html)![1]);
  const flow = data.apps.flatMap((a: any) => a.flows).find((f: any) => f.entry.label === "POST /signup");
  assert.equal(flow.chart.summary, good.summary);
  assert.equal(flow.chart.model, "test-model");
  assert.equal(flow.chart.steps.length, 3);
});

test("rejected: a made-up decision, a fake exit, a dropped failure path, a function not on the flow, too many boxes", async () => {
  const db = connect(repo);
  const tgt = `entry:${(db.prepare("SELECT app FROM entries WHERE label = 'POST /signup'").get() as { app: string }).app}:POST /signup`;
  const errs = (c: object) => {
    const r = record(db, repo, { kind: "chart", target: tgt, text: chartOf(c) });
    return r.ok ? [] : r.errors.join("\n");
  };
  const clone = () => JSON.parse(JSON.stringify(good));

  const a = clone();
  a.steps[1] = { k: "decision", text: "Is the user new?", at: "app/routes.py:9", yes: [] };
  assert.match(String(errs(a)), /a decision cites an if or switch/);

  const b = clone();
  b.steps[2].at = "app/routes.py:9";
  assert.match(String(errs(b)), /an end cites a return or throw/);

  const c = clone();
  c.steps[0] = { k: "step", text: "Check the email", at: "app/routes.py:7" };
  // the 403 stop is gone: line 7's step covers the decision, but nothing accounts for the throw on line 8
  assert.match(String(errs(c)), /app\/routes\.py:8: a decision or exit in the entry's own code is neither drawn nor listed in hidden/);

  const d = clone();
  d.hidden = [];
  assert.match(String(errs(d)), /app\/routes\.py:10: .*neither drawn nor listed/);

  const e = clone();
  e.steps[1].fn = "app/other.py::nope";
  assert.match(String(errs(e)), /isn't a function on this flow/);

  const f = clone();
  f.steps[1].at = "app/routes.py:1";
  assert.match(String(errs(f)), /isn't inside a function on this flow/);

  const g = clone();
  g.steps = [...Array.from({ length: 24 }, () => ({ k: "step", text: "x", at: "app/routes.py:9" })), ...good.steps];
  assert.match(String(errs(g)), /keep it to 24 or fewer/);
  db.close();
});
