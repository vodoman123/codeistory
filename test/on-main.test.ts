/** Work done straight on the main branch: what it's compared with, and who asked for it. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { accept } from "../src/accept.ts";
import { decideApi, refreshApi } from "../src/api.ts";
import { baseOf } from "../src/basetests.ts";
import { changeRange, resolveRange } from "../src/card.ts";
import { changeView, noteSettled, renderChange } from "../src/change.ts";
import { initParsers } from "../src/parse.ts";
import { onlyInLoop } from "../src/testbody.ts";
import { shop } from "./helpers/shop.ts";

const SETTLED = "reqs/agreed/settled.json";
type Shop = Awaited<ReturnType<typeof shop>>;
const LIST = 'app.get("/items", (req, res) => res.json([{ id: "a" }]));\nexport default app;';
const commit = (s: Shop, m: string) => (s.git("add", "-A"), s.git("commit", "-qm", m), s.git("rev-parse", "HEAD"));
const view = (s: Shop) => s.using(async (db) => (await refreshApi(s.dir, db), changeView(s.dir, db)));
const agreeAll = async (s: Shop) => {
  for (const i of (await view(s)).api.items.filter((x) => x.state === "open")) s.using((db) => decideApi(s.dir, db, { subject: i.subject, print: i.print, decision: "agreed" }));
  return s.using((db) => noteSettled(s.dir, db));
};

test("on main: a commit doesn't empty the page; answering everything does, once it's committed", async () => {
  await initParsers();
  const s = await shop();
  assert.equal(await agreeAll(s), false, "nothing changed, so there was nothing to answer");
  // the first time there's nothing to go by, so only what isn't committed shows, as before
  s.edit("src/server.js", "export default app;", LIST);
  await s.index();
  assert.equal(await agreeAll(s), true);
  const seen = commit(s, "list");
  assert.equal(changeRange(s.dir).base, seen);
  assert.deepEqual((await view(s)).api.items, []);

  s.edit("src/server.js", '{ id: "a" }', '{ id: "a", colour: "red" }');
  await s.index();
  commit(s, "colour");
  s.edit("src/unrelated.js", "1", "2");
  commit(s, "other");
  await s.index();
  const v = await view(s);
  assert.deepEqual(v.api.items.map((i) => [i.endpoint, i.state]), [["GET /items", "open"]]);
  assert.match(renderChange(v), /^What changed on main since \d{4}-\d\d-\d\d \(\w{7}\): 1 to answer/);
  assert.equal(resolveRange(s.dir).base, s.git("rev-parse", "HEAD"), "the review card still covers what isn't committed");

  assert.equal(await agreeAll(s), true);
  const again = commit(s, "agreed");
  assert.equal(baseOf(s.dir).sha, again);
  assert.deepEqual((await view(s)).api.items, []);
});

test("on main: a commit that slips something in with the answers isn't taken for the one reviewed", async () => {
  await initParsers();
  const s = await shop();
  s.edit("src/server.js", "export default app;", LIST);
  await s.index();
  await agreeAll(s);
  const seen = commit(s, "list");
  s.edit("src/server.js", '{ id: "a" }', '{ id: "a", colour: "red" }');
  await s.index();
  assert.equal(await agreeAll(s), true);
  s.edit("src/server.js", 'colour: "red"', 'colour: "red", price: 1');
  commit(s, "agreed, and more");
  await s.index();
  assert.equal(baseOf(s.dir).sha, seen);
  const [item] = (await view(s)).api.items;
  assert.equal(item.state, "open");
  assert.ok(item.changes.some((c) => c.text.startsWith("price is new")), JSON.stringify(item.changes));
});

test("on main: what's still open stays on the page when the rest is answered and committed", async () => {
  await initParsers();
  const s = await shop();
  const start = s.git("rev-parse", "HEAD");
  s.edit("src/server.js", "export default app;", LIST);
  s.edit("src/items.js", 'error: "not yours"', 'error: "not yours", owner: id');
  await s.index();
  const [first, second] = (await view(s)).api.items;
  s.using((db) => decideApi(s.dir, db, { subject: first.subject, print: first.print, decision: "agreed" }));
  assert.equal(await s.using((db) => noteSettled(s.dir, db)), false);
  commit(s, "one of two");
  assert.equal(baseOf(s.dir).sha, start);
  const v = await view(s);
  assert.equal(v.open, 1);
  assert.equal(v.api.items.find((i) => i.state === "open")!.endpoint, second.endpoint);
  assert.equal(await agreeAll(s), true);
  const done = commit(s, "the other");
  assert.equal(baseOf(s.dir).sha, done);
});

test("on main: what's sent back stays until it's put right, committed or not", async () => {
  await initParsers();
  const s = await shop();
  s.edit("src/server.js", "export default app;", LIST);
  await s.index();
  const [item] = (await view(s)).api.items;
  assert.deepEqual(item.shape, ["answers 200 (it worked) with a list of id (string)"]);
  s.using((db) => decideApi(s.dir, db, { subject: item.subject, print: item.print, decision: "sent back", note: "Say its size" }));
  assert.equal(await s.using((db) => noteSettled(s.dir, db)), false);
  commit(s, "answers");
  await s.index();
  const v = await view(s);
  assert.deepEqual([v.open, v.sentBack, v.todos.map((t) => t.text)], [0, 1, ["GET /items: Say its size"]]);
  assert.match(renderChange(v), /nothing waiting for an answer; 1 sent back/);
  // an answer kept by an older version, which didn't look at what a new endpoint answers
  const kept = join(s.dir, "reqs/agreed", readdirSync(join(s.dir, "reqs/agreed")).find((f) => f.includes("GET-items"))!);
  const old = createHash("sha256").update(JSON.stringify(["new", "a new endpoint"])).digest("hex").slice(0, 16);
  const answer = readFileSync(kept, "utf8");
  writeFileSync(kept, answer.replace(item.print!, old));
  assert.equal((await view(s)).sentBack, 1);
  writeFileSync(kept, answer);
  // on a branch that hasn't touched it, it's still to put right
  s.git("checkout", "-qb", "other");
  assert.deepEqual((await view(s)).todos.map((t) => t.text), ["GET /items: Say its size"]);
  // dealt with some other way, a person says so; it's asked about again only if this change touches it
  const { putRight } = await import("../src/questions.ts");
  const [todo] = (await view(s)).todos;
  s.using((db) => putRight(s.dir, db, todo.id));
  assert.deepEqual((await view(s)).todos, []);
  s.git("clean", "-fdq", "reqs");
  s.git("checkout", "-q", "main");
  // put right: another answer to a new endpoint is another thing to look at
  s.edit("src/server.js", '{ id: "a" }', '{ id: "a", size: 1 }');
  commit(s, "size");
  await s.index();
  assert.equal((await view(s)).open, 1);
  assert.equal(await agreeAll(s), true);
  const done = commit(s, "agreed");
  assert.equal(baseOf(s.dir).sha, done);
});

test("on main: a file left lying around, never committed, doesn't undo the answers", async () => {
  await initParsers();
  const s = await shop();
  s.edit("src/server.js", "export default app;", LIST);
  await s.index();
  s.write("notes.txt", "to do");
  await agreeAll(s);
  s.git("add", "src", "reqs");
  s.git("commit", "-qm", "list");
  assert.equal(baseOf(s.dir).sha, s.git("rev-parse", "HEAD"));
  s.edit("src/unrelated.js", "1", "2");
  commit(s, "more");
  assert.notEqual(baseOf(s.dir).sha, s.git("rev-parse", "HEAD"));
});

test("on a branch: answers are compared with where it started, and mark nothing on main", async () => {
  await initParsers();
  const s = await shop();
  const start = s.git("rev-parse", "HEAD");
  s.git("checkout", "-qb", "x");
  s.edit("src/server.js", "export default app;", LIST);
  await s.index();
  assert.equal(await agreeAll(s), false);
  assert.ok(!existsSync(join(s.dir, SETTLED)));
  commit(s, "list");
  assert.equal(baseOf(s.dir).sha, start);
});

test("a first version: compared with the commit its requirements were agreed in, and new parts belong to them", async () => {
  await initParsers();
  const s = await shop();
  s.edit(s.REQ, "  - DELETE /items/:id\n", "  - DELETE /items/:id\n  - GET /items\n");
  s.write("reqs/journeys.json", '{"journeys":[]}');
  s.using((db) => accept(s.dir, db, "R-001"));
  const start = commit(s, "requirements");
  s.edit("src/server.js", "export default app;", LIST.replace("export", 'app.get("/debug", (req, res) => res.json({ up: true }));\nexport'));
  commit(s, "first version");
  await s.index();
  assert.equal(baseOf(s.dir).sha, start);
  const v = await view(s);
  assert.deepEqual(v.api.items.map((i) => [i.endpoint, i.asked.join()]), [["GET /debug", ""], ["GET /items", "R-001"]]);
  const said = renderChange(v);
  assert.ok(said.indexOf("Nobody asked") < said.indexOf("GET /debug") && said.indexOf("agreed before, built here") < said.indexOf("GET /items"), said);

  // changing it later is another matter: its requirement reads as it did
  await agreeAll(s);
  commit(s, "agreed");
  s.edit("src/server.js", '{ id: "a" }', '{ id: "a", colour: "red" }');
  commit(s, "colour");
  await s.index();
  assert.deepEqual((await view(s)).api.items.map((i) => [i.endpoint, i.asked.join()]), [["GET /items", ""]]);
});

test("proved: checks that all sit in a loop that may go over nothing aren't proof", async () => {
  const s = await shop();
  const T = (body: string) => `import { test } from "node:test";\nimport assert from "node:assert";\nimport { deleteItem } from "../src/items.js";\nconst USERS = ["bob", "eve"];\nconst found = () => [].filter(Boolean);\nconst both = (id) => [deleteItem("bob", id), deleteItem("eve", id)];\ntest("R-001/A1 another person's item answers 403", () => {\n${body}\n});\n`;
  const over = (body: string) => (s.write("test/items.test.js", T(body)), onlyInLoop(s.dir, "test/items.test.js", 7));
  const check = 'assert.equal(deleteItem(u, "ann-1").status, 403);';
  assert.equal(over(`  for (const u of found()) {\n    ${check}\n  }`), "found()");
  assert.equal(over(`  for (const u of found()) ${check}`), "found()");
  assert.equal(over(`  const all = found();\n  all.forEach((u) => {\n    ${check}\n  });`), "all");
  for (const fine of [
    `  for (const u of ["bob"]) ${check}`,
    `  for (const u of USERS) {\n    ${check}\n  }`,
    '  for (const r of both("ann-1")) assert.equal(r.status, 403);',
    `  const all = found();\n  assert.ok(all.length);\n  for (const u of all) ${check}`,
    `  for (const u of found()) deleteItem(u, "x");\n  const u = "bob";\n  ${check}`,
    `  for (const u of USERS) {\n    for (const id of ["ann-1"]) {\n      assert.equal(deleteItem(u, id).status, 403);\n    }\n  }`,
  ]) assert.equal(over(fine), null, fine);
  s.write("test/test_items.py", "def test_a():\n    for u in found():\n        assert u\n\ndef test_b():\n    us = found()\n    assert us\n    for u in us:\n        assert u.ok\n");
  assert.equal(onlyInLoop(s.dir, "test/test_items.py", 1), "found()");
  assert.equal(onlyInLoop(s.dir, "test/test_items.py", 5), null);

  over(`  for (const u of found()) ${check}`);
  await s.index();
  s.run();
  s.read();
  assert.notEqual(s.a1().state, "verified");
  assert.match(s.a1().says, /inside a loop over found\(\)/);
});
