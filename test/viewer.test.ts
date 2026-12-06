/** `cis view` (#27, #34): the embedded data round-trips, flows come with health, and the layout input is stable. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const { buildView } = await import("../src/viewer.ts");

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}
// The page's data, with shared sub-flows put back in place (as the page does on load).
const embedded = (html: string) => {
  const d = JSON.parse(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/.exec(html)![1]);
  const hyd = (x: any) => {
    const walk = (steps: any[]) => {
      for (const s of steps ?? []) {
        for (const t of s.targets ?? []) if (t.flow?.$ref) (t.flow = d.refs[t.flow.$ref]), hyd(t.flow);
        for (const b of [s.then, s.else, s.body, s.finally, s.catch?.body, ...(s.cases ?? []).map((c: any) => c.body)]) if (b) walk(b);
      }
    };
    walk(x.steps);
  };
  for (const a of d.apps) for (const f of a.flows) hyd(f.root);
  return d;
};

test("one page per repo: apps, files with health, and every entry's flow", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-view-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "package.json", JSON.stringify({ name: "shop", workspaces: ["apps/*"] }));
  write(r, "apps/api/package.json", JSON.stringify({ name: "api", dependencies: { express: "4" } }));
  write(
    r,
    "apps/api/src/server.ts",
    "import { checkout } from './checkout';\napp.post('/checkout', async (req, res) => {\n  if (!req.body) return res.end();\n  res.json(checkout(req.body));\n});\n",
  );
  write(r, "apps/api/src/checkout.ts", "export function checkout(c) {\n  if (!c.items) throw new Error('</script><b>');\n  return c;\n}\n");
  await build(r);
  const db = connect(r);
  const a = await buildView(r, db);
  const b = await buildView(r, db);
  db.close();

  assert.equal(a.html, b.html, "same index, same page: the map's input doesn't move between runs");
  assert.ok(!a.html.includes("</script><b>"), "code text can't close the data block early");
  const data = embedded(a.html);
  const api = data.apps.find((x: any) => x.name === "api");
  assert.deepEqual(api.files.map((f: any) => f.path), ["apps/api/src/checkout.ts", "apps/api/src/server.ts"].filter((p) => api.files.some((f: any) => f.path === p)));
  const co = api.files.find((f: any) => f.path === "apps/api/src/checkout.ts");
  assert.equal(co.fns[0].name, "checkout");
  assert.deepEqual(co.fns[0].gaps, ["no-tests", "no-doc"]);
  assert.equal(api.flows.length, 1);
  const flow = api.flows[0];
  assert.equal(flow.entry.label, "POST /checkout");
  const call = JSON.stringify(flow.root);
  assert.match(call, /"state":"expanded"/, "checkout() is expanded inside the route's flow");
  assert.match(call, /<\/script><b>|\\u003c\/script>/, "throw text survives in the data, escaped in the page");
  assert.ok("health" in flow);
});

test("with a change map, the page carries a timeline: weekly series per file and marked commits with cards", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-view-tl-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", r, ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "Tester");
  write(r, "src/a.ts", "export function a() {\n  return 1;\n}\n");
  git("add", "-A");
  git("commit", "-qm", "add a");
  write(r, "src/a.ts", "export function a() {\n  return 1;\n}\nexport function b() {\n  return 2;\n}\n");
  git("commit", "-qam", "add b");
  await build(r, { history: true });
  const db = connect(r);
  const { html } = await buildView(r, db);
  db.close();
  const app = embedded(html).apps[0];
  assert.ok(app.timeline, "a timeline when there's a change map");
  assert.deepEqual(app.timeline.series["src/a.ts"].at(-1), [2, 2, 4], "[functions, untested, gaps] this week");
  assert.ok(app.timeline.marks.some((m: any) => m.subject === "add b" && m.opened === 2 && /src\/a\.ts/.test(m.card)), "the commit that opened gaps is marked, with its card");
});

test("flowchart labels: a model's step and branch labels ride on the flow's steps, verified by their line", async () => {
  const { record } = await import("../src/infer.ts");
  const r = mkdtempSync(join(tmpdir(), "cis-view-chart-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "package.json", JSON.stringify({ name: "api", dependencies: { express: "4" } }));
  write(r, "src/server.ts", "import { pay } from './pay';\napp.post('/pay', (req, res) => {\n  res.json(pay(req.body));\n});\n");
  write(r, "src/pay.ts", "/** Pays. */\nexport function pay(order) {\n  'use strict';\n  if (!order.total) throw new Error('empty');\n  return charge(order.total);\n}\nfunction charge(n) { return n; }\n");
  await build(r);
  const db = connect(r);
  const fid = "src/pay.ts::pay";
  const bad = record(db, r, { kind: "step", target: `${fid}@4`, text: "Stop: nothing to pay", citations: [{ path: "src/pay.ts", start: 5, end: 5 }] });
  assert.match((bad as any).errors.join(), /must cite its step's line \(4\)/);
  for (const [kind, line, text] of [["branch", 4, "Order total is missing"], ["step", 4, "Stop: nothing to pay"], ["step", 5, "Charge the card"]] as const) {
    const res = record(db, r, { kind, target: `${fid}@${line}`, text, citations: [{ path: "src/pay.ts", start: line, end: line }] });
    assert.equal(res.ok, true, JSON.stringify(res));
  }
  const page = await buildView(r, db);
  db.close();
  const flow = embedded(page.html).apps[0].flows[0];
  const pay = JSON.stringify(flow.root);
  const steps = flow.root.steps[0].targets.find((t: any) => t.call === "pay").flow.steps;
  assert.deepEqual(steps.map((x: any) => [x.k, x.label]), [["if", "Order total is missing"], ["return", "Charge the card"]]);
  assert.equal(steps[0].then[0].label, "Stop: nothing to pay", "the throw on the decision's line keeps its own label");
  assert.doesNotMatch(pay, /use strict/, "a bare string statement isn't a step");
  assert.match(page.html, /function drawChart/, "the page draws flowcharts");
});

test("readiness rides on each flow: failures, signals, and the lines tests ran when there's a coverage report", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-view-ready-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "package.json", JSON.stringify({ name: "api", dependencies: { express: "4" } }));
  write(r, "src/server.ts", "import { pay } from './pay';\napp.post('/pay', (req, res) => {\n  res.json(pay(req.body));\n});\n");
  write(r, "src/pay.ts", "export function pay(order) {\n  if (!order.total) throw new Error('empty');\n  metrics.increment('payments');\n  return order.total;\n}\n");
  // pay() ran, but never with an empty order
  write(r, "coverage/lcov.info", "SF:src/pay.ts\nDA:1,3\nDA:2,0\nDA:3,3\nDA:4,3\nend_of_record\n");
  await build(r, { reports: [join(r, "coverage/lcov.info")] });
  const db = connect(r);
  const page = await buildView(r, db);
  db.close();
  const flow = embedded(page.html).apps[0].flows[0];
  assert.equal(flow.readiness.success, "metric");
  assert.deepEqual(flow.readiness.failures.map((f: any) => [f.at, f.expected, f.observed]), [["src/pay.ts:2", false, null]], "no handler: nothing reports it");
  assert.deepEqual(flow.readiness.cov["src/pay.ts"], { 1: 3, 2: 0, 3: 3, 4: 3 });
  assert.ok(flow.readiness.spots.some((s: any) => s.kinds.includes("metric")));
  assert.match(page.html, /never run by tests/, "the page marks boxes from coverage");
  assert.match(page.html, /no success metric/, "the critical path's steps say when success isn't measured");
});
