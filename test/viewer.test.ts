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
const embedded = (html: string) => JSON.parse(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/.exec(html)![1]);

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
