/** The same requirement, changed on two branches at once. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { changeView, renderChange } from "../src/change.ts";
import { initParsers } from "../src/parse.ts";
import { shop } from "./helpers/shop.ts";

test("elsewhere: a branch hears that another changes the same words, or gives a new criterion the same number", async () => {
  await initParsers();
  const s = await shop();
  const text = (f: string) => readFileSync(join(s.dir, f), "utf8");
  const commit = (m: string) => (s.git("add", "-A"), s.git("commit", "-qm", m));
  const A1 = /^- \*\*A1\*\* .*$/m.exec(text(s.REQ))![0];
  const last = text(s.REQ).match(/\*\*A(\d+)\*\*/g)!.length;
  const add = (words: string) => s.write(s.REQ, text(s.REQ).replace(A1, `- **A${last + 1}** ${words}\n${A1}`));
  const lines = async () => (await s.using((db) => changeView(s.dir, db))).words.flatMap((w) => w.elsewhere.map((e) => e.line));
  s.git("checkout", "-qb", "undo");
  s.edit(s.REQ, A1, `${A1}, and they can undo it`);
  add("Undoing takes one press");
  commit("undo");
  s.git("checkout", "-q", "main");
  s.git("checkout", "-qb", "mail");
  await s.index();
  assert.deepEqual(await lines(), [], "this branch changes no words");
  add("The owner gets a mail");
  await s.index();
  assert.deepEqual(await lines(), [`Also being changed on undo, not merged yet: A1. A${last + 1} is new there and here, and says different things: number it anew on one side, in the tests too, or a test for one passes for the other.`]);
  s.edit(s.REQ, A1, `${A1}, and the owner hears of it`);
  await s.index();
  assert.match((await lines())[0], /^Also being changed on undo, not merged yet: A1, to other words than here\. A/);
  assert.match(renderChange(await s.using((db) => changeView(s.dir, db))), /! Also being changed on undo[^]*A1 there: .*they can undo it/);
  commit("mail");
  // a branch built on this one, or merged, has nothing to say
  s.git("checkout", "-qb", "mail-2");
  s.edit(s.REQ, "The owner gets a mail", "The owner gets a mail at once");
  commit("more");
  s.git("checkout", "-q", "mail");
  await s.index();
  assert.equal((await lines()).length, 1);
  s.git("checkout", "-q", "main");
  s.git("merge", "-q", "undo");
  s.git("checkout", "-q", "mail");
  await s.index();
  assert.match((await lines()).join(), /^Changed on main since this branch left it: A1, to other words than here\. A\d is new there and here/);
});
