/** Two features of one change that meet with nothing trying them together. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { meetings } from "../src/meet.ts";
import { initParsers } from "../src/parse.ts";
import { flowInfo, flowsOfRepo } from "../src/reqs.ts";
import { shop } from "./helpers/shop.ts";

const SIDES = [
  { endpoint: "POST /items/:id/done", reqs: ["R-002"] },
  { endpoint: "POST /items/:id/not-done", reqs: ["R-002"] },
  { endpoint: "POST /items/:id/free", reqs: ["R-003"] },
];
const TESTS = (body: string) => `import { test } from "node:test";
const app = {
  send: (path) => fetch(path, { method: "POST" }),
  done: (id) => app.send(\`/items/\${id}/done\`),
  undone: (id) => app.send(\`/items/\${id}/not-done\`),
  free: (id) => app.send(\`/items/\${id}/free\`),
};
${body}`;

test("meet: a new endpoint reads what another new one saves, and no test does the one and then the other", async () => {
  await initParsers();
  const s = await shop();
  s.write("src/server.js", `import express from "express";
import { mark, unmark, free } from "./work.js";
const app = express();
app.post("/items/:id/done", function doneItem(req, res) {
  res.json(mark(req.params.id));
});
app.post("/items/:id/not-done", function undoneItem(req, res) {
  res.json(unmark(req.params.id));
});
app.post("/items/:id/free", function freeItem(req, res) {
  res.json(free(req.params.id));
});
export default app;
`);
  s.write("src/work.js", `import { db } from "./db.js";
export function mark(id) {
  return db.prepare("INSERT INTO finished (item) VALUES (?)").run(id);
}
export function unmark(id) {
  return db.prepare("DELETE FROM finished WHERE item = ?").run(id);
}
export function free(id) {
  if (read(id)) throw new Error("finished");
  return db.prepare("UPDATE items SET price = 0 WHERE id = ?").run(id);
}
function read(id) {
  return db.prepare("SELECT 1 FROM finished WHERE item = ?").get(id);
}
`);
  s.write("src/db.js", "export const db = {};\n");
  const found = async (body: string, sides = SIDES) => {
    s.write("test/work.test.js", TESTS(body));
    s.git("add", "-A");
    await s.index();
    return s.using((db) => meetings(s.dir, db, sides)).map((m) => `${m.first} > ${m.then} ${m.table}`);
  };
  const apart = 'test("done", async () => {\n  await app.done(1);\n  await app.undone(1);\n});\ntest("free", async () => {\n  await app.free(1);\n});\n';
  assert.deepEqual(await found(apart), ["POST /items/:id/done > POST /items/:id/free finished"], "said once, not again for taking the mark off");
  assert.equal((await found(apart, SIDES.map((x) => ({ ...x, reqs: ["R-002"] })))).length, 0, "one requirement's own: its tests are its own business");
  assert.equal((await found(`${apart}test("the other way", async () => {\n  await app.free(1);\n  await app.done(1);\n});\n`)).length, 1, "free first says nothing about free after");
  assert.deepEqual(await found(`${apart}test("both", async () => {\n  await app.done(1);\n  await app.free(1);\n});\n`), [], "tried, and what takes the mark off with it");
  assert.deepEqual(await found('test("free", async () => {\n  await app.free(1);\n});\n'), [], "nothing asks for done by its address: tested some other way, or not at all");
});

test("two runs of the index in the same second: what's read after the second is the second's", async () => {
  await initParsers();
  const s = await shop();
  const clock = Date.now;
  const at = clock();
  Date.now = () => at;
  try {
    await s.index();
    const runs = () => s.using((db) => flowInfo(s.dir, db, flowsOfRepo(db).find((f) => f.name === "DELETE /items/:id")!.entry, new Map(), 7)!.fns.map((f) => f.path));
    assert.ok(runs().includes("src/items.js"));
    s.write("src/gone.js", "export function hide(user, id) {\n  return { status: 200, body: { user, id } };\n}\n");
    s.edit("src/server.js", 'import { deleteItem } from "./items.js"', 'import { hide } from "./gone.js"');
    s.edit("src/server.js", "deleteItem(req.user", "hide(req.user");
    s.git("add", "-A");
    await s.index();
    assert.ok(runs().includes("src/gone.js"), runs().join());
  } finally {
    Date.now = clock;
  }
});
