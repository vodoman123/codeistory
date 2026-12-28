/** The same reading in other frameworks, from an OpenAPI file, and what's said when it can't be read. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { oneOf, partsOf, yaml } from "../src/openapi.ts";
import { between, said } from "./helpers/api.ts";

test("api: Next.js route files, with a shared helper for errors and types from an alias", async () => {
  const route = `import { fail } from "@/lib/http";
import type { Room } from "@/lib/types";
declare function load(): Promise<Room[]>;
export async function GET(request: Request) {
  if (!new URL(request.url).searchParams.get("hall")) return fail("which hall?", 400);
  return Response.json({ rooms: await load() });
}
export async function POST(request: Request) {
  const body = await request.json();
  return Response.json({ id: body.name }, { status: 201 });
}
`;
  const types = "export interface Room { id: string; state: \"open\" | \"shut\"; note?: string; owner: { name: string } }\n";
  const r = await between(
    {
      "package.json": '{"name":"web","dependencies":{"next":"15"}}',
      "tsconfig.json": '{"compilerOptions":{"strict":true,"jsx":"preserve","module":"esnext","moduleResolution":"bundler","lib":["dom","esnext"],"paths":{"@/*":["./src/*"]}},"include":["src"]}',
      "src/app/api/rooms/route.ts": route,
      "src/lib/http.ts": "export function fail(error: string, status: number) {\n  return new Response(JSON.stringify({ error }), { status });\n}\n",
      "src/lib/types.ts": types,
    },
    {
      "src/lib/types.ts": types.replace('"open" | "shut"', '"open" | "shut" | "late"').replace("note?: string", "note: string").replace("name: string", "name: string | null"),
      "src/app/api/rooms/route.ts": route.replace("which hall?", "no hall").replace("id: body.name", "id: body.name, size: body.size"),
    },
  );
  assert.deepEqual(said(r), {
    "GET /api/rooms": ['rooms[].state\'s type now allows "late"', "rooms[].note is always there now", "rooms[].owner.name is now string or null, was string", '400 now says "no hall", was "which hall?"'],
    "POST /api/rooms": ["size is new (type not read)", "now reads size from the body"],
  });
});

test("api: Hono, with a mounted router", async () => {
  const items = 'import { Hono } from "hono";\nexport const items = new Hono();\nitems.get("/:id", (c) => {\n  if (c.req.param("id") === "0") return c.json({ error: "none" }, 404);\n  return c.json({ id: 1, name: "x" });\n});\n';
  const r = await between(
    { "package.json": '{"name":"api","type":"module","dependencies":{"hono":"4"}}', "index.ts": 'import { Hono } from "hono";\nimport { items } from "./items.ts";\nconst app = new Hono();\napp.route("/api/items", items);\nexport default app;\n', "items.ts": items },
    { "items.ts": items.replace(', name: "x"', "").replace("404", "410") },
  );
  assert.deepEqual(said(r), { "GET /api/items/:id": ["name is gone (string)", 'can now answer 410 "none"', 'no longer answers 404 "none"'] });
});

const SPEC = `openapi: 3.1.0
info: { title: Hall, version: "1" }
paths:
  /rooms/{id}:
    get:
      summary: |
        One room.
        With: colons
      parameters:
        - name: full
          in: query
          required: false
          schema: { type: boolean }
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema: { $ref: "#/components/schemas/Room" }
        "404":
          description: none
components:
  schemas:
    Room:
      type: object
      required: [id, capacity] # always
      properties:
        id: { type: string }
        capacity:
          type: integer
        tags:
          type: array
          items: { type: string }
`;
const PY = 'from fastapi import FastAPI\napp = FastAPI()\n\n@app.get("/rooms/{id}")\ndef room(id: str):\n    return {"id": id}\n';

test("api: an OpenAPI file speaks for code that isn't read", async () => {
  const before = { "main.py": PY, "openapi.yaml": SPEC, "requirements.txt": "fastapi\n" };
  const r = await between(before, { "openapi.yaml": SPEC.replace("required: [id, capacity]", "required: [id]").replace("        tags:\n          type: array\n          items: { type: string }\n", "").replace("required: false", "required: true") });
  assert.deepEqual(said(r), { "GET /rooms/{id}": ["tags is gone (list of string)", "capacity may be missing now", "full, from the address, is required now"] });
  assert.equal(r.items[0].source, "openapi.yaml");
});

test("api: what isn't read is listed, never counted as the same", async () => {
  const r = await between({ "main.py": PY, "a.js": "export const a = 1;\n" }, { "main.py": PY.replace('{"id": id}', "{}") });
  assert.deepEqual(r.items, []);
  assert.deepEqual(r.same, []);
  assert.deepEqual(r.unread.map((u) => [u.endpoint, u.touched]), [["GET /rooms/{id}", true]]);
  assert.match(r.unread[0].why, /Python/);
  const js = 'import express from "express";\nconst app = express();\napp.get("/x", (req, res) => { res.json(JSON.parse(globalThis.raw)); });\napp.get("/y", (req, res) => { req.pipe(res); });\napp.listen(1);\n';
  const any = await between({ "s.js": js }, { "s.js": js.replace("globalThis.raw", "globalThis.other") });
  assert.deepEqual([any.items, any.same], [[], []]);
  assert.deepEqual(any.unread.map((u) => u.endpoint), ["GET /x", "GET /y"]);
});

test("api: the YAML these files use is read, and the rest is refused", () => {
  assert.deepEqual(yaml('a: "x: y" # note\nb:\n- 1\n- c: \'it\'\'s\'\n  d: [p, {q: 2}]\ne: >\n  two\n  lines\nf: http://x.example/y\ng: plain\n  goes on\n'), { a: "x: y", b: [1, { c: "it's", d: ["p", { q: 2 }] }], e: "two lines", f: "http://x.example/y", g: "plain goes on" });
  assert.throws(() => yaml("a: &x 1\nb: *x\n"), /line 1 has an anchor/);
});

test("api: types join in words", () => {
  assert.deepEqual(partsOf('"a, or b", "c" or null'), ['"a, or b"', '"c"', "null"]);
  assert.equal(oneOf(["string or null", '"a" or "b"']), "string or null");
  assert.equal(oneOf(["boolean", "list of string"]), "boolean or list of string");
});
