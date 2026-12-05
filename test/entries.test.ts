/** Entry points (#31): routes, screens, handlers, CLIs and jobs, per framework, and a library's API. */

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
const { routeFromPath } = await import("../src/entries.ts");

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

test("routes from paths: groups and index drop out", () => {
  assert.equal(routeFromPath("(tabs)/event/[id].tsx"), "/event/[id]");
  assert.equal(routeFromPath("index.tsx"), "/");
  assert.equal(routeFromPath("api/users/route.ts"), "/api/users");
  assert.equal(routeFromPath("blog/[slug]/page.tsx"), "/blog/[slug]");
});

test("one detector per framework, each resolving to the function the flow starts at", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-entries-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "package.json", JSON.stringify({ name: "shop", workspaces: ["apps/*", "packages/*"] }));
  // Express- and Hono-style registrations, with named, inline and factory handlers
  write(r, "apps/api/package.json", JSON.stringify({ name: "api", dependencies: { express: "4" }, bin: { shopctl: "./dist/cli.js" } }));
  write(
    r,
    "apps/api/src/server.ts",
    [
      "import express from 'express';",
      "import { listUsers } from './users';",
      "const app = express();",
      "app.get('/users', listUsers);",
      "app.post('/users/:id', auth, async (req, res) => { res.send(await save(req)); });",
      "app.use('/trpc', createMiddleware({ router }));",
      "app.on('PURGE', '/cache', purge);",
      "function purge() { return 1; }",
      "cron.schedule('0 * * * *', () => sweep());",
      "",
    ].join("\n"),
  );
  write(r, "apps/api/src/users.ts", "export function listUsers(req, res) { return res.json([]); }\n");
  write(r, "apps/api/src/cli.ts", "import { listUsers } from './users';\nlistUsers(process.argv);\n");
  write(r, "apps/api/src/lambda.ts", "export const handler = awsHandler({ router });\n");
  // Next.js app router: route handlers and a page (a layout is not a screen)
  write(r, "apps/web/package.json", JSON.stringify({ name: "web", dependencies: { next: "15" } }));
  write(r, "apps/web/app/api/orders/route.ts", "export async function GET() { return Response.json([]); }\nexport async function POST(req) { return new Response(); }\n");
  write(r, "apps/web/app/(shop)/cart/page.tsx", "export default function CartPage() { return <Cart />; }\n");
  write(r, "apps/web/app/layout.tsx", "export default function Layout({ children }) { return children; }\n");
  // Workers and Deno
  write(r, "apps/edge/package.json", JSON.stringify({ name: "edge" }));
  write(r, "apps/edge/src/index.ts", "export default {\n  async fetch(req) { return new Response('ok'); },\n};\n");
  write(r, "apps/fn/package.json", JSON.stringify({ name: "fn" }));
  write(r, "apps/fn/main.ts", "Deno.serve(async (req) => {\n  return new Response('hi');\n});\n");
  // Python: FastAPI, Flask, __main__, console scripts
  write(r, "svc/pyproject.toml", '[project]\nname = "svc"\ndependencies = ["fastapi>=0.1"]\n[project.scripts]\nsvc = "svc.cli:main"\n');
  write(r, "svc/svc/app.py", '@app.get("/items/{id}")\ndef read_item(id: int):\n    return {"id": id}\n\n@bp.route("/login", methods=["GET", "POST"])\ndef login():\n    return "ok"\n');
  write(r, "svc/svc/cli.py", 'def main():\n    print("hi")\n\nif __name__ == "__main__":\n    main()\n');
  // A library: its API is its entry points
  write(r, "packages/money/package.json", JSON.stringify({ name: "@shop/money", main: "dist/index.js" }));
  write(r, "packages/money/src/index.ts", "export function format(n) { return String(n); }\nfunction internal() {}\n");

  await build(r);
  const db = connect(r);
  const rows = views.entryRows(db);
  db.close();
  const got = rows.map((e) => `${e.app} | ${e.kind} | ${e.label} | ${e.targetId?.split("::")[1] ?? (e.module ? "<module>" : e.span ? "<inline>" : "-")}`);
  for (const want of [
    "api | route | GET /users | listUsers",
    "api | route | POST /users/:id | <inline>",
    "api | route | USE /trpc | -", // createMiddleware isn't defined in the repo: nothing to resolve
    "api | route | PURGE /cache | purge",
    "api | handler | handler | -", // awsHandler isn't in the repo either
    "api | job | cron 0 * * * * | <inline>",
    "api | cli | cli shopctl | <module>",
    "web | route | GET /api/orders | GET",
    "web | route | POST /api/orders | POST",
    "web | screen | screen /cart | CartPage",
    "edge | handler | fetch | fetch",
    "fn | handler | Deno.serve | <inline>",
    "svc | route | GET /items/{id} | read_item",
    "svc | route | GET|POST /login | login",
    "svc | cli | __main__ | main",
    "svc | cli | cli svc | main",
    "@shop/money | api | api format() | format",
  ]) {
    assert.ok(got.includes(want), `missing: ${want}\n  got:\n  ${got.join("\n  ")}`);
  }
  assert.ok(!got.some((g) => g.includes("Layout")), "layouts aren't screens");
  assert.ok(!got.some((g) => g.includes("internal")), "unexported functions aren't a library's API");
});

test("Remix / React Router routes, tRPC procedures, and Next.js components that aren't pages", async () => {
  const { remixUrl } = await import("../src/entries.ts");
  assert.equal(remixUrl("_recipient+/sign.$token+/_index"), "/sign/:token");
  assert.equal(remixUrl("_authenticated+/o.$orgUrl.settings.billing"), "/o/:orgUrl/settings/billing");
  assert.equal(remixUrl("_unauthenticated+/_layout"), null, "a layout isn't a page");
  assert.equal(remixUrl("files.$"), "/files/*");

  const r = mkdtempSync(join(tmpdir(), "cis-entries-fw-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  const w = (rel: string, text: string) => {
    mkdirSync(dirname(join(r, rel)), { recursive: true });
    writeFileSync(join(r, rel), text);
  };
  w("package.json", JSON.stringify({ name: "root", workspaces: ["apps/*", "packages/*"] }));
  w("apps/web/package.json", JSON.stringify({ name: "web", dependencies: { "react-router": "7" } }));
  w("apps/web/app/routes/_recipient+/sign.$token+/_index.tsx", "export async function loader() { return 1; }\nexport async function action() { return 2; }\nexport default function SigningPage() { return null; }\n");
  w("apps/web/app/components/dialog.tsx", "export default function Dialog() { return null; }\n");
  w("apps/site/package.json", JSON.stringify({ name: "site", dependencies: { next: "15" } }));
  w("apps/site/app/about/page.tsx", "export default function About() { return null; }\n");
  w("apps/site/app/about/card.tsx", "export default function Card() { return null; }\n");
  w("packages/trpc/package.json", JSON.stringify({ name: "trpc" }));
  w(
    "packages/trpc/server/sign.ts",
    "export const signFieldRoute = authenticatedProcedure.input(z).mutation(async ({ input }) => {\n  return input;\n});\n" +
      "export const router = t.router({\n  getField: procedure.input(z).query(async () => 1),\n});\n",
  );
  await build(r);
  const db = connect(r);
  const labels = (app: string) => views.entryRows(db, app).map((e: any) => e.label).sort();
  assert.deepEqual(labels("web"), ["GET /sign/:token", "POST /sign/:token", "screen /sign/:token"], "a component isn't a screen");
  assert.deepEqual(labels("site"), ["screen /about"], "in Next.js only page.tsx is a page");
  assert.deepEqual(labels("trpc"), ["mutation signField", "query getField"]);
  db.close();
});

test("an index from another version isn't read as empty: it says to re-index", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-version-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  writeFileSync(join(r, "a.ts"), "export function a() { return 1; }\n");
  await build(r);
  const db = connect(r);
  db.prepare("UPDATE meta SET value = 'old' WHERE key = 'schema'").run();
  db.close();
  assert.throws(() => connect(r), /built by another version of codeistory\. Run `cis index`/);
  connect(r, true).close(); // cis index may rebuild it
});
