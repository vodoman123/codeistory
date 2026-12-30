import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import { loadShots, redact, shotName, SHOTS_DIR, takeShots } from "../src/shots.ts";
import { buildView } from "../src/viewer.ts";

function repo(files: Record<string, string>) {
  const r = mkdtempSync(join(tmpdir(), "cis-shots-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  return r;
}
const API = {
  "api/routes.py": [
    "from fastapi import APIRouter",
    'router = APIRouter(prefix="/items")',
    "",
    '@router.get("/")',
    "def read_items():",
    "    return []",
    "",
    '@router.get("/{id}")',
    "def read_item(id: str):",
    "    return {}",
    "",
    '@router.post("/")',
    "def create_item():",
    "    return {}",
    "",
    '@router.get("/logout")',
    "def logout():",
    "    return {}",
    "",
  ].join("\n"),
  "api/main.py": "from fastapi import FastAPI\nfrom api import routes\n\napp = FastAPI()\napp.include_router(routes.router, prefix=\"/api\")\n",
};

test("shots: GET routes are called, ids come from list responses, POST only when configured, secrets redacted", async () => {
  const r = repo({ ...API, "codeistory.shots.json": JSON.stringify({ apps: { api: "http://localhost:9" }, api: { headers: { "x-key": "$KEY" } } }) });
  await build(r);
  const db = connect(r);
  const app = (db.prepare("SELECT DISTINCT app FROM entries").get() as { app: string }).app;
  writeFileSync(join(r, "codeistory.shots.json"), JSON.stringify({ apps: { [app]: "http://localhost:9" }, api: { headers: { "x-key": "$KEY" } } }));
  const calls: string[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url} key=${(init.headers as Record<string, string>)["x-key"]}`);
    const body = url.endsWith("/api/items/") ? { data: [{ id: "abc", title: "One" }] } : { id: "abc", owner: { email: "a@b.c", access_token: "eyJsecret" } };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const { shots } = await takeShots(r, db, { only: "api", fetch: fake, env: { KEY: "k1" } });
  db.close();
  assert.deepEqual(calls, ["GET http://localhost:9/api/items/ key=k1", "GET http://localhost:9/api/items/abc key=k1"], "the list first, then the item with its id; POST isn't called");
  const item = shots.find((s) => s.label === "GET /{id}")!;
  assert.equal(item.status, 200);
  assert.match(item.body!, /"access_token": "\[redacted\]"/);
  assert.match(item.body!, /a@b\.c/, "ordinary data stays");
  assert.match(shots.find((s) => s.label === "GET /logout")!.note!, /may end a session/);
});

test("shots: remote addresses need --allow-remote; the page shows what was captured", async () => {
  const r = repo(API);
  await build(r);
  const db = connect(r);
  const app = (db.prepare("SELECT DISTINCT app FROM entries").get() as { app: string }).app;
  writeFileSync(join(r, "codeistory.shots.json"), JSON.stringify({ apps: { [app]: "https://example.com" } }));
  await assert.rejects(takeShots(r, db, { only: "api", fetch: (async () => new Response("{}")) as typeof fetch }), /isn't a local address/);
  writeFileSync(join(r, "codeistory.shots.json"), JSON.stringify({ apps: { [app]: "http://127.0.0.1:9" } }));
  await takeShots(r, db, { only: "api", fetch: (async () => new Response("[]", { headers: { "content-type": "application/json" } })) as typeof fetch });
  const page = await buildView(r, db);
  db.close();
  const data = JSON.parse(page.html.match(/<script id="data" type="application\/json">(.*?)<\/script>/s)![1]);
  const flow = data.apps.flatMap((a: any) => a.flows).find((f: any) => f.entry.label === "GET /");
  assert.equal(flow.url, "GET /api/items/");
  assert.equal(flow.shot.status, 200);
  assert.equal(flow.shot.kind, "api");
});

test("redact: secret-looking keys and bearer tokens", () => {
  assert.equal(JSON.parse(redact(JSON.stringify({ password: "x", nested: { apiKey: "y", name: "n" } }))).nested.apiKey, "[redacted]");
  assert.match(redact("Authorization: Bearer abcdefghijklmnopqrstuvwxyz"), /Bearer \[redacted\]/);
});

test("shots: a screen at phone size, and each of its states with a picture and a name of its own", async () => {
  const r = repo({
    "package.json": '{"name":"web","dependencies":{"next":"15"}}',
    "app/page.tsx": 'export default function Page() { return "home"; }\n',
    "app/orders/[id]/page.tsx": 'export default function Page() { return "order"; }\n',
    "node_modules/playwright/package.json": '{"name":"playwright","type":"module"}',
    // stands in for a browser: writes down what it was asked to open, and how big its window was
    "node_modules/playwright/index.mjs": `import { writeFileSync } from "node:fs";
const page = (c) => { let at = ""; return { on() {}, async goto(u) { at = u; return { status: () => 200 }; }, async evaluate() { return 0; }, async waitForLoadState() {}, url: () => at, title: async () => "", async screenshot({ path }) { writeFileSync(path, c.viewport.width + "x" + c.viewport.height + " " + new URL(at).pathname + new URL(at).search); } }; };
export const chromium = { launch: async () => ({ newContext: async (c) => ({ newPage: async () => page(c), close: async () => {} }), close: async () => {} }) };`,
  });
  await build(r);
  const db = connect(r);
  const config = (size: string) => writeFileSync(join(r, "codeistory.shots.json"), JSON.stringify({ apps: { web: "http://localhost:1" }, params: { id: "1" }, screens: { "/orders/[id]": { size, states: { refused: { id: "7" }, paid: { id: "9", "?thanks": "a b" } } } } }));
  config("phone");
  const { shots } = await takeShots(r, db, { only: "screens" });
  const seen = (image: string) => readFileSync(join(r, SHOTS_DIR, image), "utf8");
  assert.deepEqual(shots.map((s) => [shotName(s), seen(s.image!)]), [["/", "1280x800 /"], ["/orders/[id]", "390x844 /orders/1"], ["/orders/[id] · refused", "390x844 /orders/7"], ["/orders/[id] · paid", "390x844 /orders/9?thanks=a%20b"]]);
  const kept = loadShots(r);
  assert.deepEqual(kept.map((s) => [s.label, s.gallery?.map((g) => [g.name, seen(g.image)])]), [["screen /", undefined], ["screen /orders/[id]", [["refused", "390x844 /orders/7"], ["paid", "390x844 /orders/9?thanks=a%20b"]]]], "one picture stands for the screen; its states are beside it");
  // with an id only in its states, the first of them stands for it; compared, each speaks for itself
  writeFileSync(join(r, "codeistory.shots.json"), JSON.stringify({ apps: { web: "http://localhost:1" }, screens: { "/orders/[id]": { states: { refused: { id: "7" } } } } }));
  const only = async (still?: boolean) => (await takeShots(r, db, { only: "screens", still })).shots.map((s) => [shotName(s), s.note ?? seen(s.image!)]);
  assert.deepEqual(await only(), [["/", "1280x800 /"], ["/orders/[id]", "1280x800 /orders/7"], ["/orders/[id] · refused", "1280x800 /orders/7"]]);
  assert.deepEqual((await only(true)).map(([n]) => n), ["/", "/orders/[id] · refused"]);
  config("small");
  await assert.rejects(takeShots(r, db, { only: "screens" }), /size of \/orders\/\[id\] is "phone" or a width and height/);
  db.close();
});
