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
    { k: "step", text: "Make sure the email is allowed", at: "app/routes.py:7-8", detail: [
      { k: "decision", text: "Email banned?", at: "app/routes.py:7", yes: [{ k: "end", bad: true, text: "Stop: not allowed (403)", at: "app/routes.py:8" }] },
    ] },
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
  a.steps[0].detail[0] = { k: "decision", text: "Is the user new?", at: "app/routes.py:9", yes: [{ k: "step", text: "x", at: "app/routes.py:9" }] };
  assert.match(String(errs(a)), /a decision cites an if or switch/);

  const top = clone();
  top.steps[0] = top.steps[0].detail[0];
  assert.match(String(errs(top)), /the top level is the critical path, steps only; put this decision in the detail/);
  const unhappy = clone();
  unhappy.steps[2].bad = true;
  assert.match(String(errs(unhappy)), /the top level ends in success/);

  const b = clone();
  b.steps[2].at = "app/routes.py:9";
  assert.match(String(errs(b)), /an end cites a return or throw/);

  const c = clone();
  c.steps[0].detail = [{ k: "step", text: "Check the email", at: "app/routes.py:7" }];
  // the 403 stop is gone: line 7's step covers the decision, but nothing accounts for the throw on line 8
  assert.match(String(errs(c)), /app\/routes\.py:8 \(exit\): .*not drawn/);
  assert.match(String(errs(c)), /app\/routes\.py:7 \(decision\): .*not drawn/, "a step on the decision's line doesn't draw it");

  const d = clone();
  d.hidden = [];
  assert.match(String(errs(d)), /app\/routes\.py:10 \(decision\): .*not drawn/);

  const e = clone();
  e.steps[1].fn = "app/other.py::nope";
  assert.match(String(errs(e)), /isn't a function this flow calls/);

  const f = clone();
  f.steps[1].at = "app/routes.py:1";
  assert.match(String(errs(f)), /isn't inside a function on this flow/);

  const g = clone();
  g.steps = [...Array.from({ length: 24 }, () => ({ k: "step", text: "x", at: "app/routes.py:9" })), ...good.steps];
  assert.match(String(errs(g)), /boxes on one level; keep it to 7 and move the rest into a box's "detail"/);

  // the same boxes, moved into a box's detail, are fine: each level stays readable
  const h = clone();
  h.steps[1].detail = Array.from({ length: 6 }, () => ({ k: "step", text: "x", at: "app/routes.py:9" }));
  assert.deepEqual(errs(h), []);

  const i = clone();
  i.steps[0].detail[0].yes = [];
  assert.match(String(errs(i)), /say what happens when the answer is yes/);

  const j = clone();
  j.steps[0].detail[0].yes = [{ k: "next", text: "Skip to the next one", at: "app/routes.py:8" }];
  assert.match(String(errs(j)), /"next" cites a continue or break/);

  const k = clone();
  k.steps[1].detail = [{ k: "step", text: "x", at: "app/routes.py:120" }];
  assert.match(String(errs(k)), /isn't inside a function on this flow/);
  db.close();
});

test("going into a function means showing all its branches: a step over a range doesn't count for the decisions in it", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-chart-deep-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "package.json", JSON.stringify({ name: "shop", dependencies: { express: "4" } }));
  write(r, "src/server.ts", "import { pay } from './pay';\napp.post('/pay', (req, res) => {\n  res.json(pay(req.body));\n});\n");
  write(r, "src/pay.ts", "export function pay(order) {\n  for (const item of order.items) {\n    if (!item.price) continue;\n    charge(item);\n  }\n  if (!order.total) throw new Error('empty');\n  return order.total;\n}\nfunction charge(i) { return i; }\n");
  await build(r);
  const db = connect(r);
  const target = `entry:${(db.prepare("SELECT app FROM entries WHERE label = 'POST /pay'").get() as { app: string }).app}:POST /pay`;
  const errs = (c: object) => {
    const res = record(db, r, { kind: "chart", target, text: JSON.stringify(c) });
    return res.ok ? "" : res.errors.join("\n");
  };
  // closed: one box for pay(), citing only the call; nothing inside it needs drawing
  assert.equal(errs({ steps: [{ k: "step", text: "Charge the order", at: "src/server.ts:3", fn: "src/pay.ts::pay" }, { k: "end", text: "Send back the total", at: "src/server.ts:4" }] }), "");
  // open, but summarised over a range: the skip and the empty-order stop are missing
  const lazy = errs({ steps: [{ k: "step", text: "Charge the order", at: "src/server.ts:3", detail: [{ k: "step", text: "Charge each item", at: "src/pay.ts:2-7" }] }, { k: "end", text: "Send back the total", at: "src/server.ts:4" }] });
  assert.match(lazy, /src\/pay\.ts:3 \(decision\)/);
  assert.match(lazy, /src\/pay\.ts:6 \(decision\)/);
  assert.match(lazy, /src\/pay\.ts:6 \(exit\)/);
  // open and complete
  assert.equal(
    errs({
      steps: [
        { k: "step", text: "Charge the order", at: "src/server.ts:3", detail: [
          { k: "loop", text: "For each item", at: "src/pay.ts:2", body: [{ k: "decision", text: "No price?", at: "src/pay.ts:3", yes: [{ k: "next", text: "Skip to the next item", at: "src/pay.ts:3" }] }, { k: "step", text: "Charge it", at: "src/pay.ts:4" }] },
          { k: "decision", text: "Nothing to pay?", at: "src/pay.ts:6", yes: [{ k: "end", bad: true, text: "Stop: empty order", at: "src/pay.ts:6" }] },
          { k: "end", text: "Hand back the total", at: "src/pay.ts:7" },
        ] },
        { k: "end", text: "Send back the total", at: "src/server.ts:4" },
      ],
    }),
    "",
  );
  db.close();
});

test("journey: the app's critical path names real entry points, in order, and says which when labels repeat", async () => {
  const db = connect(repo);
  const app = (db.prepare("SELECT app FROM entries WHERE label = 'POST /signup'").get() as { app: string }).app;
  const j = (steps: object[]) => record(db, repo, { kind: "journey", target: `app:${app}`, text: JSON.stringify({ summary: "Sign-ups.", steps }) });
  assert.match((j([{ text: "Sign up", entry: "POST /signup" }]) as any).errors.join(), /at least 2 entry points/);
  assert.match((j([{ text: "Sign up", entry: "POST /signup" }, { text: "Pay", entry: "POST /pay" }]) as any).errors.join(), /no entry point "POST \/pay"/);
  db.close();
});

test("search: names, code words, strings and what models wrote, ranked; a chart box is a hit you can open", async () => {
  const { searchFresh } = await import("../src/search.ts");
  const db = connect(repo);
  const byWords = searchFresh(repo, db, "create user");
  assert.equal(byWords[0].kind, "fn");
  assert.match(byWords.map((h) => h.ref).join(), /app\/crud\.py::create_user/);
  const byMeaning = searchFresh(repo, db, "banned");
  assert.ok(byMeaning.some((h) => h.kind === "box" && /#0\.detail\.0$/.test(h.ref) && h.name === "Email banned?"), JSON.stringify(byMeaning));
  assert.ok(byMeaning.some((h) => h.kind === "fn" && h.ref === "app/routes.py::create_user"), "the box's words are on the function it cites");
  assert.ok(searchFresh(repo, db, "users").length > 0, "stemmed: users finds user");
  assert.deepEqual(searchFresh(repo, db, "zebra"), []);
  db.close();
});
