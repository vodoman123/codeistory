/** Ways "proved", "agreed" and "the same" used to be said when they weren't true. Each stays here so it can't come back. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { outcomeReview } from "../src/accept.ts";
import { loadAgreed } from "../src/agreed.ts";
import { appData } from "../src/app.ts";
import { changeView, renderChange } from "../src/change.ts";
import { baseOf, inWords, runBaseTests, setupLine, setupOf } from "../src/basetests.ts";
import { renderBeforeAfter, report } from "../src/beforeafter.ts";
import { buildCard, renderCard, resolveRange } from "../src/card.ts";
import { writePng } from "../src/png.ts";
import * as R from "../src/reqs.ts";
import { testEnv } from "../src/watch.ts";
import { hasCheck } from "../src/testbody.ts";
import { shop, TEST } from "./helpers/shop.ts";

test("proved: a real test that ran, apostrophe and all; an edit it doesn't use changes nothing", async () => {
  const s = await shop();
  assert.equal(s.a1().state, "verified", s.a1().says);
  s.edit("src/unrelated.js", "1", "2");
  await s.index();
  assert.equal(s.a1().state, "verified");
});

test("proved: an emptied test isn't proof, before or after it runs again", async () => {
  const s = await shop();
  s.write("test/items.test.js", 'import { test } from "node:test";\ntest("R-001/A1 another person\'s item answers 403", () => {\n  // assert it answers 403\n});\n'.replaceAll("person\\'s", "person's"));
  await s.index();
  assert.notEqual(s.a1().state, "verified");
  s.run();
  s.read();
  assert.notEqual(s.a1().state, "verified");
  assert.match(s.a1().says, /no check in it/);
});

test("proved: an ID in a comment beside a test doesn't make it that criterion's test", async () => {
  const s = await shop();
  s.write("test/items.test.js", 'import { test } from "node:test";\nimport assert from "node:assert";\n// not R-001/A1: still to do\ntest("adds up", () => {\n  assert.equal(1 + 1, 2);\n});\n');
  await s.index();
  s.run();
  s.read();
  assert.equal(s.a1().state, "unverified");
});

test("proved: goes out of date when anything the feature uses changes, however deep, and the card says so", async () => {
  for (const [file, from, to] of [["src/compare.js", 'id.startsWith(user + "-")', "true"], ["src/limits.js", "max: 40", "max: 3"], ["package.json", '"express":"1"', '"express":"2"']]) {
    const s = await shop();
    s.edit(file, from, to);
    await s.index();
    assert.equal(s.a1().state, "unverified", file);
    assert.match(s.a1().says, /before .* changed: run the tests again/, file);
    if (file === "package.json") continue;
    const card = await buildCard(s.dir, resolveRange(s.dir));
    assert.match(renderCard(card), /R-001/, `${file}: the card names the requirement`);
  }
});

test("proved: an old report read again after the code changed proves nothing", async () => {
  const s = await shop();
  await new Promise((ok) => setTimeout(ok, 20));
  s.edit("src/items.js", "check(user, id) ?", "true ?");
  await s.index();
  s.read();
  assert.equal(s.a1().state, "unverified", s.a1().says);
  s.run();
  s.read();
  assert.equal(s.a1().state, "failing");
});

test("proved: two tests with one name, and one fails: it fails", async () => {
  const s = await shop();
  s.write("test/a.test.js", TEST.replace("403);", "200);").replace('"bob"', '"ann"'));
  s.edit("src/items.js", "check(user, id) ?", "true ?");
  await s.index();
  s.run();
  assert.match(readFileSync(s.report, "utf8"), /<failure/);
  s.read();
  assert.equal(s.a1().state, "failing");
});

test("proved: a removed endpoint is said out loud, everywhere", async () => {
  const s = await shop();
  s.git("checkout", "-qb", "x");
  s.write("src/server.js", 'import express from "express";\nconst app = express();\nexport default app;\n');
  await s.index();
  assert.notEqual(s.a1().state, "verified");
  const d = await s.using((db) => appData(s.dir, db));
  assert.equal(d.reqs[0].state, "broken");
  assert.match(d.reqs[0].why, /DELETE \/items\/:id is gone/);
  assert.match(s.using((db) => R.renderCoverage(R.coverage(s.dir, db))), /DELETE \/items\/:id is gone/);
  const card = await buildCard(s.dir, resolveRange(s.dir));
  assert.match(renderCard(card), /R-001 .*DELETE \/items\/:id is gone/);
  assert.deepEqual(card.outcomes?.map((o) => [o.id, o.gone]), [["R-001", ["DELETE /items/:id"]]]);
});

test("proved: a model's word alone isn't proof, in the app or on the pull request", async () => {
  const s = await shop();
  s.edit(s.REQ, "verify: test", "verify: code");
  s.write("test/items.test.js", "export {};\n");
  s.edit("src/items.js", "check(user, id) ?", "true ?");
  await s.index();
  s.using((db) => {
    const v = R.recordVerdicts(s.dir, db, { verdicts: [{ req: "R-001", criterion: "A1", verdict: "pass", reason: "Looks right.", citations: [{ path: "src/items.js", start: 2, end: 4 }] }] });
    assert.deepEqual(v.errors, []);
    assert.equal(outcomeReview(s.dir, db, "main", ["R-001"])[0].proved, 0);
  });
  assert.equal(s.a1().state, "unverified");
});

test("agreed: rewording a requirement by hand isn't agreeing to it, whatever its status says", async () => {
  const s = await shop();
  s.git("checkout", "-qb", "x");
  s.edit(s.REQ, "answers 403 and the item stays", "deletes it for everyone");
  assert.match(readFileSync(join(s.dir, s.REQ), "utf8"), /status: confirmed/);
  const accepted = () => s.using((db) => outcomeReview(s.dir, db, "main", ["R-001"])[0].accepted);
  assert.equal(accepted(), false);
  assert.equal(s.req().status, "changed");
  assert.deepEqual(s.req().unagreed, ["A1"]);
  s.using((db) => R.setStatus(s.dir, db, "R-001", "confirmed"));
  assert.equal(accepted(), true, "a person agreed to these words");
  assert.deepEqual(s.req().unagreed, []);
  s.edit(s.REQ, "for everyone", "for everyone and emails them");
  assert.equal(accepted(), false, "and then they changed again");
});

test("agreed: a file per decision in reqs/agreed, with the words before and after, that a squash or two branches can't break", async () => {
  const s = await shop();
  const files = () => readdirSync(join(s.dir, "reqs/agreed")).sort();
  assert.equal(files().length, 1);
  assert.match(files()[0], /^\d{4}-\d\d-\d\d-R-001-[0-9a-f]{6}\.json$/);
  const first = JSON.parse(readFileSync(join(s.dir, "reqs/agreed", files()[0]), "utf8"));
  assert.deepEqual([first.subject, first.by, first.before.A1, first.flows], ["R-001", "Pat", null, ["DELETE /items/:id"]]);
  s.using((db) => R.setStatus(s.dir, db, "R-001", "confirmed"));
  assert.equal(files().length, 1, "agreeing to the same words again says nothing new");
  s.edit(s.REQ, "answers 403 and the item stays", "answers 404");
  s.using((db) => R.setStatus(s.dir, db, "R-001", "confirmed"));
  const second = files().map((f) => JSON.parse(readFileSync(join(s.dir, "reqs/agreed", f), "utf8"))).find((a) => a.at !== first.at);
  assert.deepEqual([second.before, second.after], [{ A1: "Deleting someone else's item answers 403 and the item stays." }, { A1: "Deleting someone else's item answers 404." }]);
  assert.deepEqual(R.loadReqs(s.dir).map((r) => r.id), ["R-001"], "the records aren't read as requirements");
});

test("agreed: a requirement from before there were records counts while its words match the main branch's", async () => {
  const s = await shop();
  rmSync(join(s.dir, "reqs/agreed"), { recursive: true });
  s.git("add", "-A");
  s.git("commit", "-qm", "no records");
  s.git("checkout", "-qb", "x");
  assert.deepEqual([s.req().status, s.req().unagreed], ["confirmed", []]);
  s.edit(s.REQ, "answers 403", "answers 404");
  assert.deepEqual([s.req().status, s.req().unagreed], ["changed", ["A1"]]);
  s.using((db) => R.setStatus(s.dir, db, "R-001", "confirmed"));
  const now = JSON.parse(readFileSync(join(s.dir, "reqs/agreed", readdirSync(join(s.dir, "reqs/agreed"))[0]), "utf8"));
  assert.deepEqual([now.before.A1, now.before.title], ["Deleting someone else's item answers 403 and the item stays.", "Delete your own items"], "the words from before the records are kept");
});

test("agreed: an agent can't agree for a person", async () => {
  const s = await shop();
  const cis = (env: Record<string, string | undefined>) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", fileURLToPath(new URL("../src/cli.ts", import.meta.url)), "-C", s.dir, "reqs", "confirm", "R-001"], { encoding: "utf8", env: { ...process.env, CLAUDECODE: undefined, CURSOR_AGENT: undefined, GEMINI_CLI: undefined, CODEX_SANDBOX: undefined, ...env } });
  const no = cis({ CLAUDECODE: "1" });
  assert.notEqual(no.status, 0);
  assert.match(no.stderr + no.stdout, /a person's to do.*Claude Code/);
  assert.equal(cis({}).status, 0);
});

const mainTests = (s: Awaited<ReturnType<typeof shop>>) => s.using((db) => runBaseTests(s.dir, db, baseOf(s.dir), R.loadReqs(s.dir), loadAgreed(s.dir)));

test("proved: a test edited to fit the code has to pass as the main branch has it too, unless the words changed", async () => {
  const s = await shop();
  s.git("checkout", "-qb", "x");
  // the rule is dropped, and the test with it
  s.edit("src/items.js", "check(user, id) ?", "true ?");
  s.edit("test/items.test.js", "403);", "200);");
  await s.index();
  s.run();
  s.read();
  assert.equal(s.a1().state, "unverified", "the edited test passes, and isn't enough");
  assert.match(s.a1().says, /main's version of R-001\/A1 another person's item answers 403 hasn't run/);
  assert.deepEqual((await mainTests(s)).failed, ["R-001/A1"]);
  assert.equal(s.a1().state, "failing");
  assert.match(s.a1().says, /main's version of .* failed, and the criterion's words haven't changed/);
  assert.match(readFileSync(join(s.dir, "test/items.test.js"), "utf8"), /200\);/, "the working tree is as it was");
  const d = await s.using((db) => appData(s.dir, db));
  assert.equal(d.reqs[0].state, "broken");
  assert.match(d.reqs[0].criteria[0].because!, /^The test that proved this on main fails with this change, and the test was changed so that it passes\. It got 200, where 403 was expected\.$/);
  const said = renderChange(await s.using((db) => changeView(s.dir, db)));
  assert.match(said, /Agreed, and its test was changed: does the new test still check it\?\n  ✗ R-001 A1[^]*It got 200, where 403 was expected/);
  assert.doesNotMatch(said, /doesn't hold now/);
  assert.match(said, /In the test “[^”]*another person's item answers 403”:\n +- .*403\);\n +\+ .*200\);/, "what the test said, and says now");
  // a person looks, and agrees to the test as it is now
  s.using((db) => R.setStatus(s.dir, db, "R-001", "confirmed"));
  assert.equal(s.a1().state, "verified", s.a1().says);
});

test("proved: a removed test is run from the main branch; new words need no old test", async () => {
  const s = await shop();
  s.git("checkout", "-qb", "x");
  s.write("test/items.test.js", TEST.replace("403);", "200);").replace("R-001/A1 another person's item answers 403", "adds up"));
  s.edit("src/items.js", "check(user, id) ?", "true ?");
  await s.index();
  assert.deepEqual((await mainTests(s)).failed, ["R-001/A1"]);
  assert.equal(s.a1().state, "failing");
  s.edit(s.REQ, "answers 403 and the item stays", "answers 200");
  assert.equal(s.a1().state, "unverified");
  assert.equal((await mainTests(s)).ran, 0);
});

test("proved: a harmless edit to a test passes both ways; one the main branch's version can't start on isn't a failure", async () => {
  const s = await shop();
  s.git("checkout", "-qb", "x");
  s.edit("test/items.test.js", "assert.equal(deleteItem", "// bob isn't ann\n  assert.equal(deleteItem");
  await s.index();
  s.run();
  s.read();
  assert.deepEqual((await mainTests(s)).failed, []);
  assert.equal(s.a1().state, "verified", s.a1().says);
  // the function is renamed, here and in the test
  for (const f of ["src/items.js", "src/server.js", "test/items.test.js"]) s.write(f, readFileSync(join(s.dir, f), "utf8").replaceAll("deleteItem", "dropItem"));
  await s.index();
  s.run();
  s.read();
  await mainTests(s);
  assert.equal(s.a1().state, "unverified");
  assert.match(s.a1().says, /failed to start here|gave no result|hasn't run/);
});

test("the same: only as far as it was opened, and never for an error page", async () => {
  const s = await shop();
  const pic = join(s.dir, "p.png");
  writeFileSync(pic, writePng({ width: 4, height: 4, data: Buffer.alloc(64, 255) }));
  const shot = (screen: string, status: number) => ({ screen, file: pic, again: pic, status });
  const res = report(s.dir, resolveRange(s.dir), [[shot("/", 200), shot("/orders", 500), shot("/new", 404)], [shot("/", 200), shot("/orders", 500), shot("/new", 200)]], { start: "x" } as never, [], Date.now());
  assert.deepEqual(res.screens.map((x) => [x.screen, x.verdict]), [["/new", "new"], ["/orders", "couldn't compare"], ["/", "same"]]);
  const text = renderBeforeAfter(res);
  assert.match(text, /\/orders answered 500/);
  assert.match(text, /1 other looks the same when opened\.\nAnything that only shows after a click or a tap wasn't looked at\./);
});

test("a check: found in the test or a helper it calls, never in a comment, a string or its own name", async () => {
  const s = await shop();
  s.write("test/x.test.js", 'function same(a) {\n  assert.ok(a);\n}\nfunction load() {\n  return 1;\n}\ntest("one", () => {\n  same(1);\n});\ntest("expect (two", () => {\n  load("assert"); /* expect(1) */\n});\ntest("three", async () => {\n  await page.getByText("hi").waitFor();\n});\n');
  s.write("test/test_y.py", 'def test_checks_total():\n    """assert it"""\n    run()\n\ndef test_two():\n    assert (\n      1\n    )\n');
  await s.index();
  s.using((db) => assert.deepEqual([["test/x.test.js", 7], ["test/x.test.js", 10], ["test/x.test.js", 13], ["test/test_y.py", 1], ["test/test_y.py", 5]].map(([f, n]) => hasCheck(s.dir, db, f as string, n as number)), [true, false, true, false, true]));
});

test("the project's tests don't get the pull request check's own token", () => {
  assert.deepEqual(testEnv({ GITHUB_ACTIONS: "true", GITHUB_TOKEN: "x", INPUT_JUNIT: "j.xml", PATH: "/bin" }), { GITHUB_ACTIONS: "true", PATH: "/bin" });
});

test("proved: a test from before a criterion's words changed says nothing about the new ones", async () => {
  const s = await shop();
  const proved = async () => {
    await s.index();
    s.run();
    s.read();
    return s.a1();
  };
  s.edit(s.REQ, "answers 403 and the item stays", "answers 404 and the item stays");
  const a1 = await proved();
  assert.equal(a1.state, "unverified");
  assert.match(a1.says, /its words changed, and no test for it did/);
  // agreed and committed on main, it's no more proved than it was
  s.using((db) => R.setStatus(s.dir, db, "R-001", "confirmed"));
  s.git("add", "-A");
  s.git("commit", "-qm", "404");
  s.git("commit", "-q", "--allow-empty", "-m", "later");
  assert.equal((await proved()).state, "unverified");
  // its name is part of it
  const was = readFileSync(join(s.dir, "test/items.test.js"), "utf8");
  s.edit("test/items.test.js", "answers 403", "answers no");
  assert.equal((await proved()).state, "verified", "renamed: someone read it again");
  s.write("test/items.test.js", was);
  assert.equal((await proved()).state, "unverified");
  // the same words set out differently aren't new words
  const again = await shop();
  again.edit(again.REQ, "answers 403 and the item stays", "answers 403  and the item stays");
  await again.index();
  assert.equal(again.a1().state, "verified", again.a1().says);
});

test("proved: a setup several tests share is part of each", async () => {
  const s = await shop();
  const set = (id: string) => `${TEST.split("test(")[0]}function theirs() {\n  return "${id}";\n}\ntest("R-001/A1 another person's item answers 403", () => {\n  assert.equal(deleteItem("bob", theirs()).status, 403);\n});\n`;
  s.write("test/items.test.js", set("ann-1"));
  s.git("add", "-A");
  s.git("commit", "-qm", "setup");
  s.edit(s.REQ, "and the item stays", "and says why");
  s.write("test/items.test.js", set("ann-2"));
  await s.index();
  s.run();
  s.read();
  assert.equal(s.a1().state, "verified", s.a1().says);
});

test("proved: a test's own text is told apart from its neighbour's, quotes in a regular expression or not", async () => {
  const s = await shop();
  const near = (price: string) => `test("R-001/A1 another person's item answers 403", () => {\n  assert.match("so it can't", /can't/);\n  assert.equal(deleteItem("bob", "ann-1").status, 403);\n});\ntest("prices", () => {\n  assert.equal(${price}, ${price});\n});\n`;
  const head = TEST.split("test(")[0];
  s.write("test/items.test.js", head + near("1"));
  s.git("add", "-A");
  s.git("commit", "-qm", "near");
  s.git("checkout", "-qb", "x");
  s.write("test/items.test.js", head + near("2"));
  await s.index();
  s.run();
  s.read();
  assert.doesNotMatch(s.a1().says, /was changed here/);
  assert.equal(s.a1().state, "verified", s.a1().says);
});

test("proved: a test named with a value counts under the names it runs as", () => {
  const ran = [{ name: "R-001/A1 counts 3 hours", file: null, status: "pass" as const }, { name: "R-001/A1 counts days", file: null, status: "pass" as const }];
  assert.deepEqual(R.resultsOf(ran, { file: "test/a.test.js", name: "R-001/A1 counts ${n} hours" }).map((r) => r.name), ["R-001/A1 counts 3 hours"]);
});

test("proved: a shared setup changed under tests nobody edited: those that fail with the main branch's one are named", async () => {
  const s = await shop();
  const T = (name: string, who: string) => `import { test } from "node:test";\nimport assert from "node:assert";\nimport { item } from "./setup.js";\nimport { deleteItem } from "../src/items.js";\ntest("${name}", () => {\n  assert.equal(deleteItem("${who}", item()).status, ${who === "ann" ? 200 : 403});\n});\n`;
  s.edit(s.REQ, "  - verify: test\n", "  - verify: test\n- **A2** Your own item is deleted\n  - verify: test\n");
  s.write("test/setup.js", 'export const item = () => "ann-1";\n');
  s.write("test/own.test.js", T("R-001/A2 your own item is deleted", "ann"));
  s.using((db) => R.setStatus(s.dir, db, "R-001", "confirmed"));
  s.git("add", "-A");
  s.git("commit", "-qm", "own");
  s.git("checkout", "-qb", "x");
  // ids get longer than the limit here, and the setup is changed to a short one
  s.edit("src/compare.js", 'id.startsWith(user + "-")', 'id.startsWith(user + "+")');
  s.edit("test/setup.js", "ann-1", "ann+1");
  await s.index();
  s.run();
  s.read();
  assert.equal(s.req().criteria[1].state, "verified", "it passes, on the new setup");
  const run = (setup: boolean) => s.using((db) => runBaseTests(s.dir, db, baseOf(s.dir), R.loadReqs(s.dir), loadAgreed(s.dir), { setup }));
  assert.equal((await run(false)).setup, null, "only when asked: it can be most of the tests");
  const b = await run(true);
  assert.deepEqual([b.ran, b.setup!.files, b.setup!.tests.map((t) => t.key)], [0, ["test/setup.js"], ["R-001/A2"]]);
  assert.match(setupLine(b.setup!, "main"), /^test\/setup\.js changed, which tests nobody edited use\. With main's version of it, one test that passes here fails: R-001\/A2\./);
  const found = () => s.using((db) => setupOf(s.dir, db, baseOf(s.dir)))?.tests.length ?? null;
  assert.equal(found(), 1);
  s.edit("src/compare.js", '"+")', '"+" )');
  await s.index();
  assert.equal(found(), null, "the code changed since: nothing is claimed about it");
  s.edit("src/compare.js", 'user + "+" ', 'user[0]');
  s.edit("test/setup.js", "ann+1", "ann-11");
  await s.index();
  s.run();
  s.read();
  const c = await run(true);
  assert.deepEqual([c.setup!.ran, c.setup!.tests], [1, []]);
  assert.match(setupLine(c.setup!, "main"), /with main's version, the 1 that ran still pass/);
});

test("proved: a test that reads the same and fails with the main branch's setup says so, and a person can settle it", async () => {
  const s = await shop();
  const set = (id: string) => `${TEST.split("test(")[0]}function theirs() {\n  return "${id}";\n}\ntest("R-001/A1 another person's item answers 403", () => {\n  assert.equal(deleteItem("bob", theirs()).status, 403);\n});\n`;
  s.write("test/items.test.js", set("ann-1"));
  s.git("add", "-A");
  s.git("commit", "-qm", "theirs");
  s.git("checkout", "-qb", "x");
  // the rule is narrower now, and only what the test starts from follows it
  s.edit("src/compare.js", 'id.startsWith(user + "-")', '!id.startsWith("zed-")');
  s.write("test/items.test.js", set("zed-1"));
  await s.index();
  s.run();
  s.read();
  assert.deepEqual((await mainTests(s)).failed, ["R-001/A1"]);
  assert.match(s.a1().says, /if it's right with the test setup as it is here, agree to R-001 again/);
  const d = await s.using((db) => appData(s.dir, db));
  assert.match(d.reqs[0].criteria[0].because!, /fails with this change\. The test itself reads the same: what it shares with other tests was changed\./);
  s.using((db) => R.setStatus(s.dir, db, "R-001", "confirmed"));
  assert.equal(s.a1().state, "verified", s.a1().says);
});

test("proved: what a failed test said is put in plain words, or left out", () => {
  assert.equal(inWords("The input did not match the regular expression /3 seats left in/. Input:'Seats'"), "It looked for “3 seats left in” and didn't find it.");
  assert.equal(inWords("The input did not match the regular expression /Room booked for 2 nights over"), "It looked for “Room booked for 2 nights…” and didn't find it.");
  assert.equal(inWords("Expected values to be strictly equal: 200 !== 403"), "It got 200, where 403 was expected.");
  for (const said of ["Expected values to be strictly deep-equal:+ actual - expected  [-   4,    0,+   0  ]", "The input did not match the regular expression /^a+(b|c)\\d/. Input:''", "boom", undefined]) assert.equal(inWords(said), null);
});

test("proved: when the build before the tests fails, no test is run on what's left of an older one, and what was known is kept", async () => {
  const s = await shop();
  s.git("checkout", "-qb", "x");
  s.edit("test/items.test.js", "403);", "403); // same");
  s.edit("test/items.test.js", '"bob", "ann-1"', '"eve", "ann-1"');
  await s.index();
  s.run();
  s.read();
  assert.deepEqual([(await mainTests(s)).passed, s.a1().state], [1, "verified"]);
  const kept = readFileSync(join(s.dir, ".codeistory/base-results.json"), "utf8");
  const suites = JSON.parse(readFileSync(join(s.dir, "codeistory.tests.json"), "utf8"));
  suites.suites[0].before = "echo Module not found: react && exit 3";
  s.write("codeistory.tests.json", JSON.stringify(suites));
  const r = await mainTests(s);
  assert.equal(r.ran, 0);
  assert.match(r.note!, /"before" in codeistory\.tests\.json failed \(exit 3\), so no test was run: Module not found: react/);
  assert.equal(readFileSync(join(s.dir, ".codeistory/base-results.json"), "utf8"), kept);
});
