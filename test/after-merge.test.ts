/** What a merge leaves behind: one number for two criteria, an index of the code from before, results from before. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, renameSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { changeView, provedText, renderChange } from "../src/change.ts";
import { refresh } from "../src/indexer.ts";
import { initParsers } from "../src/parse.ts";
import * as R from "../src/reqs.ts";
import { shop } from "./helpers/shop.ts";

const A2 = "\n- **A2** Undoing a delete takes one press.\n  - verify: test\n- **A2** Saying why takes a short reason.\n  - verify: test\n";

test("two criteria with one number: a test named for it proves neither, and nobody can agree to them", async () => {
  await initParsers();
  const s = await shop();
  s.git("checkout", "-qb", "both");
  s.write(s.REQ, readFileSync(join(s.dir, s.REQ), "utf8").trimEnd() + A2);
  s.write("test/undo.test.js", 'import { test } from "node:test";\nimport assert from "node:assert";\ntest("R-001/A2 undo takes one press", () => {\n  assert.equal(1, 1);\n});\n');
  await s.index();
  s.run();
  const seen = () => s.using((db) => (R.readJunit(s.dir, [s.report], db), R.coverage(s.dir, db)));
  assert.deepEqual(seen().reqs[0].criteria.map((c) => c.state), ["verified", "unverified", "unverified"]);
  assert.match(R.renderCoverage(seen()), /2 criteria of R-001 are numbered A2, so its tests can't say which they prove/);
  assert.match(renderChange(await s.using((db) => changeView(s.dir, db))), /! 2 criteria of R-001 are numbered A2/);
  assert.throws(() => s.using((db) => R.setStatus(s.dir, db, "R-001", "confirmed")), /numbered A2/);
  // one renumbered: the test says which it proves again
  s.edit(s.REQ, "- **A2** Saying", "- **A3** Saying");
  await s.index();
  assert.deepEqual(seen().reqs[0].criteria.map((c) => c.state), ["verified", "verified", "unverified"]);
  // two requirements with one id prove nothing either
  s.write("reqs/shop/R-001-other.md", readFileSync(join(s.dir, s.REQ), "utf8").replace("Delete your own items", "Something else"));
  assert.equal(seen().totals.verified, 0);
});

test("the index follows the code: added, changed, renamed or removed, and only then", async () => {
  await initParsers();
  const s = await shop();
  await s.index();
  const has = (id: string) => s.using((db) => !!db.prepare("SELECT 1 FROM functions WHERE id = ?").get(id));
  const fresh = () => s.using((db) => refresh(s.dir, db));
  for (const f of ["src/items.js", "src/unrelated.js", "src/server.js"]) utimesSync(join(s.dir, f), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  assert.equal(await fresh(), false);
  s.write("src/undo.js", "export function undo() {\n  return 1;\n}\n");
  utimesSync(join(s.dir, "src/undo.js"), new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  assert.equal(await fresh(), true);
  assert.ok(has("src/undo.js::undo"));
  utimesSync(join(s.dir, "src/undo.js"), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  assert.equal(await fresh(), false);
  renameSync(join(s.dir, "src/undo.js"), join(s.dir, "src/again.js"));
  assert.equal(await fresh(), true);
  assert.ok(has("src/again.js::undo") && !has("src/undo.js::undo"));
  rmSync(join(s.dir, "src/again.js"));
  assert.equal(await fresh(), true);
});

test("results from before the code changed say when they're from, and none at all isn't 0 proved", async () => {
  await initParsers();
  const s = await shop();
  await s.index();
  const say = () => s.using((db) => R.renderCoverage(R.coverage(s.dir, db)));
  assert.equal(provedText({ proved: 0, of: 2, checked: false }), "not checked yet: no test results");
  assert.equal(provedText({ proved: 0, of: 2, checked: true }), "0 of 2 proved");
  s.run();
  s.using((db) => R.readJunit(s.dir, [s.report], db));
  assert.match(say(), /\(test results from \d{4}-\d\d-\d\d \d\d:\d\d\)/);
  s.edit("src/limits.js", "40", "50");
  await s.index();
  assert.match(say(), /\(test results from \d{4}-\d\d-\d\d \d\d:\d\d, before the code changed: run the tests again\)/);
});
