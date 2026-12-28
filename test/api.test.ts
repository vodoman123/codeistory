/** What a change does to the API, read from the code: fields, refusals, what it takes, and who uses it. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { between, said } from "./helpers/api.ts";

const SERVER = `import express from "express";
import { roomsRoute, refundRoute } from "./routes.js";
const app = express();
app.get("/api/rooms", roomsRoute);
app.get("/api/refund/:id", refundRoute);
app.listen(1);
`;
const ROUTES = `import { listRooms, find } from "./data.js";
export function roomsRoute(req, res) {
  res.json(listRooms());
}
export function refundRoute(req, res) {
  const b = find(req.params.id);
  if (!b) return res.status(404).json({ error: "no such booking" });
  res.json({ id: b.id, refund: b.price });
}
`;
const DATA = `const rooms = [{ id: "oak", capacity: 12, price: 4000 }];
export function listRooms() {
  return rooms.map((r) => ({ id: r.id, capacity: r.capacity, price: r.price }));
}
export const find = (id) => rooms.find((r) => r.id === id);
`;
const PAGE = `import { listRooms } from "../data.js";
export default function Rooms() {
  return <ul>{listRooms().map((r) => <li>{r.id} for {r.capacity}</li>)}</ul>;
}
`;
const HALL = { "server.js": SERVER, "routes.js": ROUTES, "data.js": DATA, "pages/index.tsx": PAGE };

test("api: a field that goes is named, with who used it, in plain JavaScript and through a function in another file", async () => {
  const r = await between(HALL, {
    "data.js": DATA.replace("capacity: r.capacity, price: r.price", "priceCents: r.price"),
    "pages/index.tsx": PAGE.replace(" for {r.capacity}", ""),
  });
  assert.deepEqual(said(r), { "GET /api/rooms": ["capacity is gone (number)", "price is gone (number)", "priceCents is new (number)"] });
  const gone = r.items[0].changes[0];
  assert.deepEqual(gone.users.map((u) => [u.path, u.line, u.screen, u.still]), [["pages/index.tsx", 3, "/", null]]);
  assert.deepEqual(r.same, ["GET /api/refund/:id"]);
});

test("api: a page that still reads what's gone is said to", async () => {
  const caller = 'export async function load() {\n  const rooms = await fetch("/api/rooms").then((r) => r.json());\n  return rooms.map((r) => r.capacity);\n}\n';
  const r = await between({ ...HALL, "web/load.js": caller, "web/save.js": 'fetch("/api/rooms", { method: "POST" });\n' }, { "data.js": DATA.replace("capacity: r.capacity, ", "") });
  assert.deepEqual(r.items[0].callers.map((c) => `${c.path}:${c.line}`), ["web/load.js:2"], "the POST isn't a caller of the GET");
  assert.deepEqual(r.items[0].changes[0].users.map((u) => [u.path, u.still]), [["pages/index.tsx", 3], ["web/load.js", 3]]);
});

test("api: a new refusal, other error text, a new status and new input are changes, though no field is", async () => {
  const r = await between(HALL, {
    "routes.js": ROUTES.replace("  res.json(listRooms())", '  if (!req.headers.authorization) return res.status(401).json({ error: "sign in" });\n  res.json(listRooms())')
      .replace("no such booking", "not yours")
      .replace("  res.json({ id: b.id, refund: b.price })", "  const { reason } = req.query;\n  res.status(201).json({ id: b.id, refund: String(b.price) + reason })"),
  });
  assert.deepEqual(said(r), {
    "GET /api/refund/:id": ["answers 201, was 200", "refund is now string, was number", '404 now says "not yours", was "no such booking"', "now reads reason from the address"],
    "GET /api/rooms": ['can now answer 401 "sign in"', "now reads the authorization header"],
  });
});

test("api: endpoints added and removed; a refactor and a renamed parameter show nothing", async () => {
  const r = await between(HALL, { "server.js": SERVER.replace('app.get("/api/refund/:id", refundRoute);', 'app.post("/api/rooms", roomsRoute);') });
  assert.deepEqual(r.items.map((i) => [i.endpoint, i.verdict]), [["GET /api/refund/:id", "removed"], ["POST /api/rooms", "new"]]);
  const same = await between(HALL, {
    "server.js": SERVER.replace(":id", ":booking"),
    "routes.js": ROUTES.replace("req.params.id", "req.params.booking").replace("  res.json(listRooms());", "  const all = listRooms();\n  return res.status(200).json(all);"),
  });
  assert.deepEqual(same.items, []);
  assert.equal(same.same.length, 2);
});
