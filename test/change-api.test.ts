/** API changes on the page for a change: who asked, and answers that hold for exactly what was shown. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { apisOf, decideApi, refreshApi, type ApiItem } from "../src/api.ts";
import { appData } from "../src/app.ts";
import { changeView, renderChange } from "../src/change.ts";
import { initParsers } from "../src/parse.ts";
import { todos } from "../src/questions.ts";
import { shop } from "./helpers/shop.ts";

test("change: API differences are listed by who asked, and answered; a refusal is work until it's undone", async () => {
  await initParsers();
  const s = await shop();
  s.edit("src/server.js", "export default app;", 'app.get("/items", (req, res) => res.json([{ id: "a", size: 1 }]));\nexport default app;');
  await s.index();
  s.git("add", "-A");
  s.git("commit", "-qm", "list");
  s.git("checkout", "-qb", "x");
  const view = () => s.using(async (db) => (await refreshApi(s.dir, db), changeView(s.dir, db)));
  assert.deepEqual((await view()).api.items, []);

  s.edit("src/server.js", ", size: 1", "");
  s.edit("src/items.js", 'error: "not yours"', 'error: "not yours", owner: id');
  s.edit(s.REQ, "answers 403 and the item stays", "answers 403, says whose it is, and the item stays");
  await s.index();
  assert.equal(apisOf(s.dir, []).state, "old", "what was read before the edit isn't shown as if it were now");
  const v = await view();
  assert.deepEqual(v.api.items.map((i) => [i.endpoint, i.asked.join(), i.changes.map((c) => c.text)]), [
    ["GET /items", "", ["size is gone (number)"]],
    ["DELETE /items/:id", "R-001", ["owner is new (type not read)"]],
  ]);
  assert.equal(v.open, 3);
  const said = renderChange(v);
  assert.ok(said.indexOf("Nobody asked") < said.indexOf("GET /items") && said.indexOf("GET /items") < said.indexOf("R-001 Delete"), said);
  const d = await s.using((db) => appData(s.dir, db));
  assert.match(d.inbox.find((i) => i.kind === "change")!.title, /2 API endpoints/);

  const [list, del] = v.api.items;
  const answer = (i: ApiItem, decision: string, note?: string) => s.using((db) => decideApi(s.dir, db, { subject: i.subject, print: i.print, decision, note }));
  assert.throws(() => answer(list, "sent back"), /say what's wrong/);
  assert.equal(answer(list, "sent back", "Keep size").state, "sent back");
  assert.equal(answer(del, "agreed").state, "agreed");
  const file = readdirSync(join(s.dir, "reqs/agreed")).find((f) => f.includes("GET-items"))!;
  assert.deepEqual(JSON.parse(readFileSync(join(s.dir, "reqs/agreed", file), "utf8")).changes, ["size is gone (number)"]);
  const work = () => s.using((db) => todos(s.dir, db)).map((t) => [t.text, t.done]);
  assert.deepEqual(work(), [["GET /items: Keep size", false]]);
  assert.match(renderChange(await view()), /GET \/items .*sent back by Pat: Keep size/);

  s.edit("src/server.js", '{ id: "a" }', '{ id: "a", size: 1, colour: "red" }');
  await s.index();
  assert.throws(() => answer(list, "agreed"), /code changed since/);
  const again = await view();
  assert.deepEqual(again.api.items.map((i) => [i.endpoint, i.state, i.asks]), [["GET /items", "open", ["Keep size"]], ["DELETE /items/:id", "agreed", []]]);
  assert.throws(() => answer(list, "agreed"), /changed since you opened/);
  assert.deepEqual(work(), [["GET /items: Keep size", true]]);
});

test("change: endpoints that only gained a refusal are apart from what nobody asked for; any other difference isn't", async () => {
  await initParsers();
  const s = await shop();
  const route = (inside: string) => `app.post("/items/:id/keep", (req, res) => { ${inside} res.json({ ok: true }); });\nexport default app;`;
  s.edit("src/server.js", "export default app;", route(""));
  await s.index();
  s.git("add", "-A");
  s.git("commit", "-qm", "keep");
  s.git("checkout", "-qb", "x");
  const view = async () => (await s.index(), s.using(async (db) => (await refreshApi(s.dir, db), changeView(s.dir, db))));
  s.edit("src/server.js", route(""), route('if (req.params.id === "0") return res.status(409).json({ error: "The shop is closed." });'));
  const v = await view();
  assert.deepEqual(v.api.items.map((i) => [i.endpoint, i.refuses]), [["POST /items/:id/keep", ["The shop is closed."]]]);
  assert.match(renderChange(v), /Now also refused, and no rule here says so/);
  assert.doesNotMatch(renderChange(v), /Nobody asked for this/);
  s.edit("src/server.js", "res.json({ ok: true })", "res.json({ done: true })");
  const more = await view();
  assert.equal(more.api.items[0].refuses, null);
  assert.match(renderChange(more), /Nobody asked for this/);
});
