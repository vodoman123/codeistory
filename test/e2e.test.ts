/** End-to-end flows (#32): from an entry point through the code, with honest edges. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const views = await import("../src/views.ts");
const { e2eFlow, renderE2E } = await import("../src/e2e.ts");

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

async function fixture() {
  const r = mkdtempSync(join(tmpdir(), "cis-e2e-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "package.json", JSON.stringify({ name: "shop", workspaces: ["apps/*", "packages/*"] }));
  write(r, "apps/api/package.json", JSON.stringify({ name: "api", dependencies: { express: "4", "@shop/money": "*" } }));
  write(
    r,
    "apps/api/src/server.ts",
    [
      "import express from 'express';",
      "import { checkout } from './checkout';",
      "const app = express();",
      "app.post('/checkout', async (req, res) => {",
      "  if (!req.body) return res.status(400).end();",
      "  const order = await checkout(req.body, (x) => x);",
      "  res.json(order);",
      "});",
      "",
    ].join("\n"),
  );
  write(
    r,
    "apps/api/src/checkout.ts",
    [
      "import { db } from './db';",
      "import { format } from '@shop/money';",
      "export async function checkout(cart, done) {",
      "  validate(cart);",
      "  done(cart);",
      "  const total = price(cart);",
      "  await db.query('insert');",
      "  await fetch('https://pay.example');",
      "  mystery(cart);",
      "  return format(total);",
      "}",
      "function validate(cart) { if (!cart.items) throw new Error('empty'); }",
      "function price(cart) { return discount(cart); }",
      "function discount(cart) { return deeper(cart); }",
      "function deeper(cart) { return price(cart); }",
      "",
    ].join("\n"),
  );
  write(r, "apps/api/src/db.ts", "import { Pool } from 'pg';\nexport const db = new Pool();\n");
  write(r, "packages/money/package.json", JSON.stringify({ name: "@shop/money", main: "dist/index.js" }));
  write(r, "packages/money/src/index.ts", "export function format(n) { return String(n); }\n");
  await build(r);
  return r;
}

test("an entry's flow expands calls, collapses past the depth, and marks what it can't follow", async () => {
  const r = await fixture();
  const db = connect(r);
  const entry = views.entryRows(db, "api").find((e) => e.label === "POST /checkout")!;
  assert.ok(entry, "the route is an entry point");
  const e = (await e2eFlow(r, db, entry as any, 2, 60))!;
  const text = renderE2E(e);
  db.close();

  assert.match(text, /^POST \/checkout   /, "an inline handler is just the entry: no '→ inline handler'");
  assert.match(text, /if !req\.body\s+→ return res\.status\(400\)\.end\(\)/);
  assert.match(text, /▾ checkout\(\)/, "the handler's call is expanded");
  assert.match(text, /▾ validate\(\)/, "depth 2: checkout's own calls expand too");
  assert.match(text, /db\.query\(\) ⇢ database/, "db comes from a module that wraps pg");
  assert.match(text, /fetch\(\) ⇢ http/);
  assert.match(text, /▾ format\(\)\s+packages\/money\/src\/index\.ts:1/, "a workspace package's code is followed");
  assert.match(text, /\?mystery\(\)/, "an unresolved call is shown, not guessed");
  assert.doesNotMatch(text, /\?done\(\)/, "a parameter is a callback, not unknown code");
  assert.match(text, /▸ discount\(\)/, "past the depth: collapsed");
  assert.deepEqual(e.boundaries, ["database", "http"]);
  assert.deepEqual(e.unknown, ["mystery"]);
});

test("recursion and repeats show as a link back, not an endless chain", async () => {
  const r = await fixture();
  const db = connect(r);
  const entry = views.entryRows(db, "api").find((e) => e.label === "POST /checkout")!;
  const e = (await e2eFlow(r, db, entry as any, 6, 200))!;
  const text = renderE2E(e);
  db.close();
  assert.match(text, /▾ deeper\(\)/);
  assert.match(text, /↺ price\(\)/, "deeper() calls price() again: shown as a repeat");
});

test("typed parameters (#7): an aliased database session leaves the code; a repo class's method resolves", async () => {
  const { typeHead } = await import("../src/flow.ts");
  assert.equal(typeHead("Annotated[Session, Depends(get_db)]"), "Session");
  assert.equal(typeHead(": Optional[UserRepo]"), "UserRepo");
  assert.equal(typeHead("Repo | None"), "Repo");
  assert.equal(typeHead("Promise<Db>"), "Db");
  assert.equal(typeHead("str"), null);

  const r = mkdtempSync(join(tmpdir(), "cis-e2e-types-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "app/__init__.py", "");
  write(r, "app/deps.py", "from typing import Annotated\nfrom sqlmodel import Session\nSessionDep = Annotated[Session, Depends(get_db)]\n");
  write(r, "app/repo.py", "class UserRepo:\n    def save(self, user):\n        return user\n");
  write(
    r,
    "app/routes.py",
    [
      "from fastapi import APIRouter",
      "from app.deps import SessionDep",
      "from app.repo import UserRepo",
      "router = APIRouter()",
      "@router.delete('/items/{id}')",
      "def delete_item(session: SessionDep, repo: UserRepo, id: int):",
      "    item = session.get(id)",
      "    repo.save(item)",
      "    session.delete(item)",
      "",
    ].join("\n"),
  );
  await build(r);
  const db = connect(r);
  const entry = views.entryRows(db, "").find((e) => /delete/i.test(e.label) || /delete_item/.test(String((e as any).fid ?? (e as any).name)))!;
  assert.ok(entry, "the route is an entry point");
  const text = renderE2E((await e2eFlow(r, db, entry as any, 2, 60))!);
  db.close();
  assert.match(text, /session\.get\(\) ⇢ database/, "SessionDep → Annotated[Session] → sqlmodel");
  assert.match(text, /session\.delete\(\) ⇢ database/);
  assert.match(text, /▾ repo\.save\(\)/, "a method on a repo class is followed");
  assert.match(text, /▾ UserRepo\.save\(\)\s+app\/repo\.py:2/);
});
