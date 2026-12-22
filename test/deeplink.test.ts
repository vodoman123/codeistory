/** Deep links: "how does X work?" answered with a URL that opens X's flow, step and screenshot in the page. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const { build } = await import("../src/indexer.ts");
const { initParsers } = await import("../src/parse.ts");
const { connect } = await import("../src/store.ts");
const { deepLink, recordServe, resolveLink } = await import("../src/deeplink.ts");
const { buildSearch } = await import("../src/search.ts");

before(() => initParsers());

const SRC = `import express from "express";
const app = express();

export async function listUsers(req: any, res: any) {
  const users = await loadUsers(req.query.team);
  if (!users.length) return res.status(404).send("none");
  res.json(users);
}

export async function loadUsers(team: string) {
  if (!team) throw new Error("team required");
  return fetchRows(team);
}

function fetchRows(team: string) { return db.query("select", [team]); }

export function orphan() { return 1; }

app.get("/users", listUsers);
app.get("/health", (req: any, res: any) => res.send("ok"));
`;

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

async function makeRepo(): Promise<string> {
  const r = mkdtempSync(join(tmpdir(), "cis-link-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "src/server.ts", SRC);
  write(r, "package.json", '{"dependencies":{"express":"4"}}');
  execFileSync("git", ["-C", r, "add", "-A"]);
  execFileSync("git", ["-C", r, "-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "init"]);
  await build(r);
  const app = (connect(r).prepare("SELECT app FROM entries LIMIT 1").get() as { app: string }).app;
  write(r, ".codeistory/shots/manifest.json", JSON.stringify([{ app, label: "GET /users", path: "src/server.ts", kind: "screen", url: "http://localhost:3000/users", at: "2026-12-21T00:00:00Z", ok: true, status: 200, ms: 40, image: "users.png" }]));
  return r;
}

test("an entry, a function it reaches, a function nothing reaches, and words", async () => {
  const r = await makeRepo();
  const db = connect(r);
  buildSearch(r, db);
  const key = (db.prepare("SELECT app FROM entries LIMIT 1").get() as { app: string }).app;

  const entry = resolveLink(r, db, "GET /users");
  assert.equal(entry.hash, `go=${encodeURIComponent(`entry:${key}:GET /users`)}`);
  assert.equal(entry.kind, "flow");
  assert.equal(entry.shows, "screenshot");

  const reached = resolveLink(r, db, "fetchRows");
  assert.equal(reached.hash, `go=${encodeURIComponent(`entry:${key}:GET /users`)}&fn=${encodeURIComponent("src/server.ts::fetchRows")}`);
  assert.deepEqual(reached.via, ["src/server.ts::listUsers", "src/server.ts::loadUsers", "src/server.ts::fetchRows"]);
  assert.match(reached.opens, /reaches fetchRows\(\) through listUsers\(\) → loadUsers\(\)/);
  assert.equal(reached.shows, "screenshot");

  const lone = resolveLink(r, db, "orphan");
  assert.equal(lone.hash, `fn=${encodeURIComponent("src/server.ts::orphan")}`);
  assert.equal(lone.kind, "function");

  const words = resolveLink(r, db, "team required");
  assert.match(words.hash, /&fn=src%2Fserver\.ts%3A%3AloadUsers$/, "the function whose string matches, in the flow that reaches it");

  const health = resolveLink(r, db, "GET /health");
  assert.equal(health.shows, null, "nothing captured for it");

  assert.throws(() => resolveLink(r, db, "zzz_nothing"), /nothing in the index matches/);
  db.close();
});

test("a static link forwards to view.html#…, since macOS drops a file URL's fragment", async () => {
  const r = await makeRepo();
  const db = connect(r);
  const l = await deepLink(r, db, "loadUsers");
  assert.ok(!l.url.includes("#"), l.url);
  const page = readFileSync(fileURLToPath(l.url), "utf8");
  assert.match(page, /location\.replace\("\.\.\/view\.html#go=entry%3A[^"]*&fn=src%2Fserver\.ts%3A%3AloadUsers"\)/);
  assert.ok(existsSync(join(r, ".codeistory", "view.html")), "the page was written");
  db.close();
});

test("while cis serve runs, links point at it", async () => {
  const r = await makeRepo();
  const db = connect(r);
  const clear = recordServe(r, 4999);
  try {
    const l = await deepLink(r, db, "GET /users");
    assert.equal(l.url, `http://127.0.0.1:4999/map#${resolveLink(r, db, "GET /users").hash}`);
  } finally {
    clear();
  }
  assert.ok((await deepLink(r, db, "GET /users")).url.startsWith("file://"), "back to the file once it stops");
  // a server that died without cleaning up doesn't count
  writeFileSync(join(r, ".codeistory", "serve.json"), JSON.stringify({ port: 4998, pid: 2 ** 22 + 12345 }));
  assert.ok((await deepLink(r, db, "GET /users")).url.startsWith("file://"));
  db.close();
});

test("the MCP server offers link and says to use it when explaining", async () => {
  const r = await makeRepo();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--disable-warning=ExperimentalWarning", join(import.meta.dirname, "../src/cli.ts"), "-C", r, "mcp"],
    stderr: "ignore",
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  try {
    assert.match(client.getInstructions() ?? "", /how something .* works.*call `link`/s);
    const res: any = await client.callTool({ name: "link", arguments: { target: "loadUsers" } });
    const l = JSON.parse(res.content[0].text);
    assert.equal(l.shows, "screenshot");
    assert.match(l.opens, /flow "GET \/users", which reaches loadUsers\(\)/);
  } finally {
    await client.close();
  }
});

test("the page opens what its address names, and names what's open", () => {
  // the page is one script in a template: check the wiring is there (the browser check is in the PR notes)
  const page = readFileSync(join(import.meta.dirname, "../src/viewer-page.ts"), "utf8");
  assert.match(page, /var linked = fromHash\(\);\n\s*if \(!linked\) setTab\("overview"\);/);
  assert.match(page, /if \(linked\) return; setTab\(/, "the questions tab doesn't take over a linked view");
  assert.match(page, /linkHash\("go=" \+ encodeURIComponent\(f\.key\)\)/, "opening a flow updates the address");
});
