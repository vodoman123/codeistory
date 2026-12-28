/** The other kinds of endpoint the docs say are read. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { inWords } from "../src/api.ts";
import { between, said } from "./helpers/api.ts";

test("api: Fastify, answering with reply.code().send()", async () => {
  const s = 'import Fastify from "fastify";\nconst app = Fastify();\napp.get("/rooms", async (request, reply) => {\n  if (!request.query.hall) return reply.code(400).send({ error: "which hall?" });\n  return reply.send({ id: "oak", size: 2 });\n});\napp.listen({ port: 1 });\n';
  const r = await between({ "package.json": '{"name":"f","type":"module","dependencies":{"fastify":"5"}}', "s.js": s }, { "s.js": s.replace(", size: 2", "").replace("code(400)", "code(422)") });
  assert.deepEqual(said(r), { "GET /rooms": ["size is gone (number)", 'can now answer 422 "which hall?"', 'no longer answers 400 "which hall?"'] });
});

test("api: a Next.js API page, and a Remix loader and action", async () => {
  const page = "export default function handler(req, res) {\n  res.status(200).json({ id: 1, name: \"x\" });\n}\n";
  const next = await between({ "package.json": '{"name":"n","dependencies":{"next":"15"}}', "pages/api/room.ts": page }, { "pages/api/room.ts": page.replace("id: 1", 'id: "1"') });
  assert.deepEqual(said(next), { "ANY /api/room": ["id is now string, was number"] });

  const route = 'import { json } from "@remix-run/node";\nexport async function loader() {\n  return json({ rooms: [{ id: "a", size: 1 }] });\n}\nexport async function action({ request }) {\n  const form = await request.json();\n  return Response.json({ ok: form.id });\n}\n';
  const remix = await between(
    { "package.json": '{"name":"r","dependencies":{"@remix-run/node":"2","@remix-run/react":"2"}}', "app/routes/rooms.ts": route },
    { "app/routes/rooms.ts": route.replace(", size: 1", "").replace("ok: form.id", "ok: form.name") },
  );
  assert.deepEqual(said(remix), { "GET /rooms": ["rooms[].size is gone (number)"], "POST /rooms": ["now reads name from the body", "no longer reads id from the body"] });
});

test("api: a Swagger 2 file, in JSON, with its base path", async () => {
  const spec = {
    swagger: "2.0",
    basePath: "/v1",
    paths: { "/rooms": { post: { parameters: [{ in: "body", name: "room", required: true, schema: { type: "object", required: ["name"], properties: { name: { type: "string" } } } }], responses: { 200: { description: "ok", schema: { type: "array", items: { $ref: "#/definitions/Room" } } } } } } },
    definitions: { Room: { type: "object", properties: { id: { type: "string" }, state: { type: "string", enum: ["open", "shut"] } } } },
  };
  const next = structuredClone(spec);
  next.definitions.Room.properties.state.enum.push("late");
  next.paths["/rooms"].post.parameters[0].schema.required = [];
  const r = await between({ "swagger.json": JSON.stringify(spec) }, { "swagger.json": JSON.stringify(next) });
  assert.deepEqual(said(r), { "POST /v1/rooms": ['state\'s type now allows "late"', "name, from the body, is optional now"] });
});

test("api: form data's fields are input too, and an API page is listed once in a single-package app", async () => {
  const s = 'export async function POST(request) {\n  const form = await request.formData();\n  if (!form.get("id")) return Response.json({ error: "which?" }, { status: 400 });\n  return Response.json({ ok: true });\n}\n';
  const r = await between(
    { "package.json": '{"name":"n","dependencies":{"next":"15"}}', "app/api/rooms/route.ts": s, "pages/api/room.ts": "export default function handler(req, res) {\n  res.json({ id: 1 });\n}\n" },
    { "app/api/rooms/route.ts": s.replace('get("id")', 'get("name")') },
  );
  assert.deepEqual(said(r), { "POST /api/rooms": ["now reads name from the body", "no longer reads id from the body"] });
  assert.deepEqual([r.same, r.unread], [["ANY /api/room"], []]);
});

const WRAPPED = {
  "package.json": '{"name":"n","dependencies":{"next":"15"}}',
  "tsconfig.json": '{"compilerOptions":{"strict":true,"module":"preserve","moduleResolution":"bundler","allowImportingTsExtensions":true,"noEmit":true}}',
  "lib/refusal.ts": "export class Refusal extends Error {\n  status: number;\n  field?: string;\n  constructor(status: number, message: string, field?: string) {\n    super(message);\n    this.status = status;\n    this.field = field;\n  }\n}\n",
  "lib/http.ts": `import { Refusal } from "./refusal.ts";
type Body = Record<string, unknown>;
async function bodyOf(req: Request): Promise<Body> {
  const body = await req.json().catch(() => null);
  return body && typeof body === "object" ? (body as Body) : {};
}
export async function answer(req: Request, work: (body: Body) => object): Promise<Response> {
  try {
    const out = work(await bodyOf(req));
    return out instanceof Response ? out : Response.json(out);
  } catch (e) {
    if (e instanceof Refusal) return Response.json({ error: e.message, field: e.field }, { status: e.status });
    return Response.json({ error: "Something went wrong." }, { status: 500 });
  }
}
export const forMember = (req: Request, work: (body: Body, member: string) => object) =>
  answer(req, (body) => {
    if (!req.headers.get("x-member")) throw new Refusal(401, "Sign in first.");
    return work(body, "ann");
  });
`,
  "lib/rooms.ts": `import { Refusal } from "./refusal.ts";
export interface Room { id: string; size: number }
export function book(member: string, input: Record<string, unknown>, left: number): { room: Room; by: string } {
  if (!input.hours) throw new Refusal(400, "Say how long.", "hours");
  if (Number(input.hours) > left) throw new Refusal(409, \`Only \${left} hours left.\`);
  return { room: { id: "oak", size: 2 }, by: member };
}
`,
  "app/api/rooms/route.ts": 'import { forMember } from "../../../lib/http.ts";\nimport { book } from "../../../lib/rooms.ts";\nexport async function POST(req: Request) {\n  return forMember(req, (body, member) => book(member, body, 4));\n}\n',
};
test("api: an answer made by a function handed to a shared wrapper, and errors thrown deep in the code", async () => {
  const { "lib/rooms.ts": rooms } = WRAPPED;
  const same = await between(WRAPPED, { "readme.md": "x" });
  assert.deepEqual([same.items, same.partly, same.same], [[], [], ["POST /api/rooms"]], "all of it is read");
  const r = await between(WRAPPED, { "lib/rooms.ts": rooms.replace("by: member };", "by: member, account: { card: 4, plan: \"a\" } };").replace("by: string }", "by: string; account: { card: number; plan: string } }").replace("Say how long.", "How long for?").replace("Refusal(409", "Refusal(422").replaceAll("input.hours", "input.time") });
  assert.deepEqual(said(r), {
    "POST /api/rooms": [
      "account is new (object with card, plan)",
      'can now answer 422 "Only … hours left."',
      'no longer answers 409 "Only … hours left."',
      '400 now says "How long for?", was "Say how long."',
      "now reads time from the body",
      "no longer reads hours from the body",
    ],
  });
});

test("api: the sentences of a refusal kept in a list, or one of two; a list that isn't all sentences is left out", async () => {
  const { "lib/rooms.ts": rooms } = WRAPPED;
  const why = (list: string, use: string) => ({ "lib/rooms.ts": rooms.replace("export ", `const CLOSED: Record<string, string> = ${list};\nexport `).replace("  if (!input.hours)", `  const why = ${use};\n  if (why) throw new Refusal(423, why);\n  if (!input.hours)`) });
  const says = async (list: string, use: string) => said(await between(WRAPPED, why(list, use)))["POST /api/rooms"].filter((x) => /423/.test(x));
  const LIST = '{ night: "Closed at night.", "bank holiday": "Closed today." }';
  assert.deepEqual(await says(LIST, "CLOSED[member]"), ['can now answer 423 "Closed at night." or "Closed today."']);
  assert.deepEqual(await says(LIST, "CLOSED.night"), ['can now answer 423 "Closed at night."']);
  assert.deepEqual(await says(LIST, 'left ? CLOSED.night : "Full."'), ['can now answer 423 "Closed at night." or "Full."']);
  assert.deepEqual(await says('{ night: "Closed at night.", other: member() }', "CLOSED[member]"), ["can now answer 423"]);
});

test("api: another refusal with a number it could already answer: its words come from a helper, or can't be read", async () => {
  const { "lib/rooms.ts": rooms } = WRAPPED;
  const says = async (helper: string, use: string) => said(await between(WRAPPED, { "lib/rooms.ts": rooms.replace("export function", `${helper}\nexport function`).replace("  if (!input.hours)", `  if (left === 0) throw new Refusal(409, ${use});\n  if (!input.hours)`) }));
  const only = (text: string) => ({ "POST /api/rooms": [text] });
  assert.deepEqual(await says("export const closed = (name: string) => `${name} is closed.`;", "closed(member)"), only('409 can now say "… is closed."'));
  assert.deepEqual(
    (await says('function why(late: boolean): string {\n  if (late) return "Too late.";\n  return "Closed.";\n}', "why(left < 1)"))["POST /api/rooms"],
    ['409 can now say "Closed."', '409 can now say "Too late."'],
  );
  assert.deepEqual(await says("const given = (x: string) => x;", "given(member)"), only("409 can now be answered for another reason, whose words couldn't be read"));
});

test("api: an error whose status can't be told keeps the answer unread, not the same", async () => {
  const more = { ...WRAPPED, "lib/refusal.ts": WRAPPED["lib/refusal.ts"] + "export class Full extends Refusal {\n  constructor(at: number) {\n    super(at, \"Full.\");\n  }\n}\n", "lib/rooms.ts": WRAPPED["lib/rooms.ts"].replace("{ Refusal }", "{ Full, Refusal }").replace("  return {", "  if (left < 0) throw new Full(left);\n  return {") };
  const r = await between(more, { "readme.md": "x" });
  assert.deepEqual(r.partly, ["POST /api/rooms"]);
});

test("api in words: each number says what it means, once, and screens go by the names they were given", () => {
  const use = (screen: string | null) => ({ path: "app/x.tsx", line: 3, screen });
  const c = (text: string) => ({ op: "new" as const, part: "words" as const, text, users: [use("/rooms")] });
  const item = { endpoint: "POST /api/rooms", changes: [c('can now answer 409 "Full"'), c('409 can now say "Closed"'), c("answers 201, was 200"), c("409px is new (number)"), c("can now answer 499")], callers: [use("/rooms"), use("/other"), use(null)], shape: ["answers 404", 'answers 401 "Sign in"', "takes id in the body"] } as any;
  const [got] = inWords([item], (s) => (s === "/rooms" ? "The rooms" : null));
  assert.deepEqual(got.changes.map((x) => x.text), ['can now answer 409 (not possible as things are now) "Full"', '409 can now say "Closed"', "answers 201 (it worked, something was made), was 200 (it worked)", "409px is new (number)", "can now answer 499"]);
  assert.deepEqual(got.shape, ["answers 404 (no such thing)", 'answers 401 (not signed in) "Sign in"', "takes id in the body"]);
  assert.deepEqual(got.callers.map((u) => u.screen), ["“The rooms”", "/other", null]);
  assert.equal(got.changes[0].users[0].screen, "“The rooms”");
});
