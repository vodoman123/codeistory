import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";

function repo(files: Record<string, string>) {
  const r = mkdtempSync(join(tmpdir(), "cis-mounts-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  return r;
}
async function urls(r: string) {
  await build(r);
  const db = connect(r);
  const rows = db.prepare("SELECT kind, label, url FROM entries WHERE kind IN ('route', 'screen') ORDER BY label").all() as any[];
  db.close();
  return rows.map((x) => [x.kind, x.label, x.url]);
}

test("urls: FastAPI routers under prefixes, through include_router and a settings constant", async () => {
  const r = repo({
    "app/core/config.py": 'class Settings:\n    API_V1_STR: str = "/api/v1"\n\nsettings = Settings()\n',
    "app/api/routes/items.py": 'from fastapi import APIRouter\n\nrouter = APIRouter(prefix="/items", tags=["items"])\n\n@router.get("/")\ndef read_items():\n    return []\n\n@router.get("/{id}")\ndef read_item(id: int):\n    return {"id": id}\n',
    "app/api/routes/login.py": 'from fastapi import APIRouter\n\nrouter = APIRouter(tags=["login"])\n\n@router.post("/login/access-token")\ndef login():\n    return {}\n',
    "app/api/main.py": "from fastapi import APIRouter\nfrom app.api.routes import items, login\n\napi_router = APIRouter()\napi_router.include_router(login.router)\napi_router.include_router(items.router)\n",
    "app/main.py": "from fastapi import FastAPI\nfrom app.api.main import api_router\nfrom app.core.config import settings\n\napp = FastAPI()\napp.include_router(api_router, prefix=settings.API_V1_STR)\n",
  });
  assert.deepEqual(await urls(r), [
    ["route", "GET /", "GET /api/v1/items/"],
    ["route", "GET /{id}", "GET /api/v1/items/{id}"],
    ["route", "POST /login/access-token", "POST /api/v1/login/access-token"],
  ]);
});

test("urls: Hono chains mounted with route(), and TanStack Router screens", async () => {
  const r = repo({
    "server/account.ts": "import { Hono } from 'hono';\n\nexport const accountRoute = new Hono()\n  .get('/accounts', async (c) => {\n    const s = c.get('session');\n    return c.json(s);\n  });\n",
    "server/auth.ts": "import { Hono } from 'hono';\nimport { accountRoute } from './account';\n\nexport const auth = new Hono()\n  .use(async (c, next) => {\n    c.set('x', 1);\n\n    await next();\n  })\n  .route('/', accountRoute);\n",
    "server/router.ts": "import { Hono } from 'hono';\nimport { auth } from './auth';\n\nconst app = new Hono();\napp.route('/api/auth', auth);\n",
    "web/src/routes/_layout.tsx": "export const Route = createFileRoute('/_layout')({ component: Layout });\nfunction Layout() { return null; }\n",
    "web/src/routes/_layout/items.tsx": "export const Route = createFileRoute('/_layout/items')({ component: Items });\nfunction Items() { return null; }\n",
    "web/src/routes/_layout/index.tsx": "export const Route = createFileRoute('/_layout/')({ component: Dashboard });\nfunction Dashboard() { return null; }\n",
    "web/src/routes/users.$id.tsx": "export const Route = createFileRoute('/users/$id')({ component: User });\nfunction User() { return null; }\n",
  });
  const got = await urls(r);
  assert.deepEqual(
    got.filter((x) => x[0] === "screen").map((x) => x[1]),
    ["screen /", "screen /items", "screen /users/:id"],
    "a pathless layout isn't a screen, and isn't in the URL",
  );
  assert.deepEqual(got.find((x) => x[1] === "GET /accounts"), ["route", "GET /accounts", "GET /api/auth/accounts"]);
});
