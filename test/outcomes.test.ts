import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import * as R from "../src/reqs.ts";
import { buildCard, renderCard, resolveRange } from "../src/card.ts";
import { cardMarkdown, outcomeChecks, type GitHub } from "../src/action.ts";

const MAIN = ["from fastapi import FastAPI", "app = FastAPI()", "", '@app.get("/items")', "def list_items():", "    return items()", ""].join("\n");

test("outcome review: the PR comment leads with what changes for agreed requirements; checks fail only on a broken criterion; product OK waits for acceptance", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-outcomes-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", r, ...a], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  for (const [p, t] of Object.entries({ "app/main.py": MAIN, "tests/test_items.py": "def test_r001_a1_lists():\n    assert True\n", ".gitignore": ".codeistory/\n" })) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  await build(r);
  let db = connect(r);
  R.recordDrafts(r, db, R.flowsOfRepo(db)[0].app, { reqs: [{ title: "List your items", outcome: "People see their items.", flows: ["GET /items"], criteria: [{ text: "The list shows your items, newest first.", verify: "test", at: ["app/main.py:5-6"] }] }] });
  R.setStatus(r, db, "R-001", "confirmed");
  db.close();
  git("add", "-A");
  git("commit", "-qm", "start");

  // a branch: the criterion changes, and the code
  git("checkout", "-qb", "dates");
  R.editReq(r, "R-001", { criteria: [{ ...R.loadReqs(r)[0].criteria[0], text: "The list shows your items, newest first, with the date each was created." }] });
  writeFileSync(join(r, "app/main.py"), MAIN.replace("return items()", "return with_dates(items())"));
  writeFileSync(join(r, "tests/test_items.py"), "def test_r001_a1_lists():\n    assert dates\n");
  await build(r);
  db = connect(r);
  const j = join(r, ".codeistory", "j.xml");
  writeFileSync(j, '<testsuite><testcase classname="tests.test_items" name="test_r001_a1_lists"/></testsuite>');
  R.readJunit(r, [j], db);
  db.close();
  git("commit", "-qam", "dates");

  let card = await buildCard(r, resolveRange(r, "main"));
  assert.equal(card.outcomes?.length, 1);
  const o = card.outcomes![0];
  assert.equal(o.accepted, false, "its words changed and nobody accepted it yet");
  assert.deepEqual(o.changes.map((c) => c.kind), ["changed"]);
  let md = cardMarkdown(card);
  assert.ok(md.indexOf("### Outcome review") < md.indexOf("lane"), "outcomes lead the comment");
  assert.match(md, /\| \*\*R-001\*\* List your items \| A1: The list shows your items, newest ~~first\.~~ \*\*first, with the date each was created\.\*\* \| 1\/1 \| waiting \|/);
  assert.match(md, /Waiting on product OK for R-001/);
  assert.match(renderCard(card), /R-001 A1: .*\[-first\.-\]\{\+first, with the date each was created\.\+\}/);

  // checks: outcomes pass; product OK waits
  const posted: any[] = [];
  const g: GitHub = { api: "https://api.github.test", repo: "acme/shop", token: "t", fetch: (async (_u: string, init: any) => { posted.push(JSON.parse(init.body)); return new Response("{}", { status: 201 }); }) as any };
  await outcomeChecks(g, "abc", card.outcomes!, true, () => {});
  assert.deepEqual(posted.map((p) => [p.name, p.conclusion]), [["codeistory · outcomes", "success"], ["codeistory · product OK", "action_required"]]);

  // accepted on the branch: product OK passes
  db = connect(r);
  R.setStatus(r, db, "R-001", "confirmed");
  db.close();
  git("commit", "-qam", "accepted");
  card = await buildCard(r, resolveRange(r, "main"));
  assert.equal(card.outcomes![0].accepted, true);
  md = cardMarkdown(card);
  assert.match(md, /✓ accepted/);

  // a criterion that fails: the outcomes check fails
  db = connect(r);
  writeFileSync(j, '<testsuite><testcase classname="tests.test_items" name="test_r001_a1_lists"><failure/></testcase></testsuite>');
  R.readJunit(r, [j], db);
  db.close();
  card = await buildCard(r, resolveRange(r, "main"));
  posted.length = 0;
  await outcomeChecks(g, "abc", card.outcomes!, false, () => {});
  assert.deepEqual(posted.map((p) => [p.name, p.conclusion, p.output.title]), [["codeistory · outcomes", "failure", "R-001 A1 fail"]]);
  assert.match(cardMarkdown(card), /\*\*R-001 A1 fails\.\*\*/);
});
