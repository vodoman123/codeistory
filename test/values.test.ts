/** Numbers and switches that change in the code: named, with what they were, and whose they are. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { sendBack } from "../src/accept.ts";
import { baseOf } from "../src/basetests.ts";
import { changeView, renderChange } from "../src/change.ts";
import { initParsers } from "../src/parse.ts";
import { loadReqs } from "../src/reqs.ts";
import { changedValues, valueLine } from "../src/values.ts";
import { shop } from "./helpers/shop.ts";

test("values: a limit that no screen, answer or test shows is listed, with the requirement whose code uses it", async () => {
  await initParsers();
  const s = await shop();
  s.write("src/rules.js", "export const KEEP_DAYS = 14;\nconst ON = false; // for now\nexport const DAY = 24 * 60;\nexport function old(age, xs) {\n  return ON && age > 30 && xs[0];\n}\n");
  s.edit("src/check.js", "return owner(user, id);", "return owner(user, id) && KEEP_DAYS > 0;");
  s.edit("src/check.js", 'import { owner }', 'import { KEEP_DAYS } from "./rules.js";\nimport { owner }');
  s.git("add", "-A");
  s.git("commit", "-qm", "rules");
  s.git("checkout", "-qb", "x");
  const values = () => s.using((db) => changedValues(s.dir, db, baseOf(s.dir).sha, loadReqs(s.dir).map((r) => ({ ...r, changed: false }))));
  // not values: a comment, a place in a list, a new line, sample data
  s.edit("src/rules.js", "xs[0]", "xs[1]");
  s.edit("src/rules.js", "// for now", "// since 2024");
  s.write("scripts/seed.js", "const N = 1;\n");
  s.write("src/new.js", "export const NEW = 3;\n");
  await s.index();
  assert.deepEqual(values(), []);
  s.edit("src/rules.js", "14", "365");
  s.edit("src/rules.js", "ON = false", "ON = true");
  s.edit("src/rules.js", "24 * 60", "24 * 90");
  s.edit("src/rules.js", "age > 30", "age > 90");
  s.edit("src/limits.js", "max: 40", "max: 400");
  await s.index();
  assert.deepEqual(values().map((v) => [valueLine(v), v.reqs.map((r) => r.id)]), [
    ["max is 400, was 40", ["R-001"]],
    ["KEEP_DAYS is 365, was 14", ["R-001"]],
    ["ON is true, was false", []],
    ["DAY is 24 * 90, was 24 * 60", []],
    ["90, was 30, in: return ON && age > 90 && xs[1];", []],
  ]);
  const v = await s.using((db) => changeView(s.dir, db));
  assert.match(renderChange(v), /KEEP_DAYS is 365, was 14 {2}src\/rules\.js:1\n {6}used by R-001 Delete your own items, whose words didn't change/);
  // sent back, it's the agent's turn, not something still to answer
  s.using((db) => sendBack(s.dir, db, "R-001", "KEEP_DAYS is 365, was 14: two weeks"));
  const after = await s.using((db) => changeView(s.dir, db));
  assert.deepEqual([after.open, after.sentBack - v.sentBack], [v.open, 1]);
});
