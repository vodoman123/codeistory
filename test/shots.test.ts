import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import { redact, takeShots } from "../src/shots.ts";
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
