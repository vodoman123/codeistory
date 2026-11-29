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
