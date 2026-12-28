import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "../src/indexer.ts";
import { connect } from "../src/store.ts";
import { loadReqs } from "../src/reqs.ts";
import * as N from "../src/newproject.ts";
import { appData } from "../src/app.ts";

const DRAFT = {
  journeys: [
    { name: "Sign up and log in", reqs: [{ key: "R1", title: "Sign up", outcome: "Anyone can create an account.", criteria: [{ text: "A new email and password creates the account", verify: "test" }, "A taken email answers 'email taken'"] }] },
    { name: "Share a list", reqs: [{ key: "R2", title: "Share a list", outcome: "Owners share a list with a link.", criteria: [{ text: "A share link lets others add items", verify: "test" }] }] },
  ],
  questions: [
    { id: "Q1", text: "A share link is opened by someone signed out. What happens?", req: "R2", choices: [{ label: "Ask to sign in, then open", criterion: "Signed out, the link asks to sign in, then opens the list" }, { label: "Open read-only", criterion: "Signed out, the link opens the list read-only" }] },
    { id: "Q2", text: "Can people with the link delete items?", req: "R2", choices: [{ label: "Add and tick only", criterion: "People with the link can't delete items" }, { label: "Add, tick and delete", criterion: "People with the link can delete items" }] },
  ],
};

test("new project: describe, draft (checked), answer, confirm writes reqs/ and commits; the track names what to build next", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-new-"));
  N.initRepo(r);
  execFileSync("git", ["-C", r, "config", "user.email", "t@t"]);
  execFileSync("git", ["-C", r, "config", "user.name", "t"]);
  assert.match(readFileSync(join(r, ".gitignore"), "utf8"), /^\.codeistory\/$/m);
  assert.throws(() => N.describe(r, { description: "lists" }), /say a little more/);
  N.describe(r, { description: "A shared shopping list. People sign up, create lists, and share them with a link.", name: "Listy", stack: "Hono and SQLite" });
  assert.match(N.draftWork(r).instructions, /journeys/);

  // a draft that doesn't hold together is refused, and nothing is kept
  const bad = N.recordDraft(r, { journeys: [{ name: "X", reqs: [{ key: "R1", title: "A", criteria: [] }] }], questions: [{ id: "Q1", text: "?", req: "R9", choices: [{ label: "only one" }] }] });
  assert.match(bad.errors.join("\n"), /at least one criterion[\s\S]*R9 isn't a requirement[\s\S]*2-4 choices/);
  assert.match(bad.errors.join("\n"), /R1 A: its outcome/);
  assert.match(N.recordDraft(r, { journeys: [{ name: "X", reqs: [{ key: "R1", title: "A title that goes on and on until nobody can read it at a glance", outcome: "o", criteria: ["it works"] }] }] }).errors.join(), /60 characters or fewer/);
  assert.equal(N.loadNew(r)!.draft, undefined);
  assert.deepEqual(N.recordDraft(r, DRAFT, "test-model").errors, []);

  // answering adds the chosen criterion to the draft, shown as added
  N.answerNew(r, "Q1", 0);
  const share = N.applied(N.loadNew(r)!)[1].reqs[0];
  assert.deepEqual(share.criteria.map((c) => [c.text, !!c.added]), [["A share link lets others add items", false], ["Signed out, the link asks to sign in, then opens the list", true]]);
  assert.throws(() => N.answerNew(r, "Q1", 5), /choose 0-1/);
  // the person's own answer becomes the criterion, and they can reword one
  N.answerNew(r, "Q1", -1, undefined, "Signed out, the link says who shared it");
  N.editDraft(r, "R1", 0, "A new email creates the account");
  assert.throws(() => N.editDraft(r, "R9", 0, "x y z"), /no drafted requirement/);

  // confirming writes agreed requirements and the journey order, and commits them; Q2 takes its first choice
  const c = N.confirmNew(r);
  assert.ok(c.commit, "committed");
  const reqs = loadReqs(r);
  assert.deepEqual(reqs.map((x) => [x.id, x.title, x.status, x.criteria.length]), [["R-001", "Sign up", "confirmed", 2], ["R-002", "Share a list", "confirmed", 3]]);
  assert.match(reqs[1].criteria[2].text, /can't delete items/);
  assert.deepEqual(N.loadJourneys(r)!.journeys, [{ name: "Sign up and log in", reqs: ["R-001"] }, { name: "Share a list", reqs: ["R-002"] }]);
  assert.equal(reqs[0].criteria[0].text, "A new email creates the account");
  // what was ruled out, chosen and turned down is kept in the repo, and handed to whoever builds
  const brief = N.loadBrief(r)!;
  assert.match(brief, /share them with a link\.[\s\S]*## Built with\n\nHono and SQLite/);
  assert.match(brief, /signed out\. What happens\?\*\* \(R-002\)\n  Signed out, the link says who shared it\. Turned down: Ask to sign in, then open; Open read-only\./);
  assert.match(brief, /Add and tick only \(nobody answered: this was the draft's default\)\. Turned down: Add, tick and delete\./);
  assert.match(execFileSync("git", ["-C", r, "log", "-1", "--format=%s"], { encoding: "utf8" }), /^Requirements for Listy/);
  assert.ok(!execFileSync("git", ["-C", r, "status", "--porcelain"], { encoding: "utf8" }).includes("reqs/"), "everything in reqs/ is committed");
  assert.throws(() => N.confirmNew(r), /already confirmed/);
  assert.ok(existsSync(join(r, ".codeistory", "new.json")));

  // no code yet: everything is in progress (not built), and the first journey's requirement is next
  await build(r);
  const db = connect(r);
  const d = await appData(r, db);
  assert.equal(d.draft, null);
  assert.deepEqual(d.track!.next, { id: "R-001", journey: "Sign up and log in" });
  assert.deepEqual(d.reqs.map((x) => x.state), ["progress", "progress"]);
  assert.equal(d.inbox.length, 0, "agreed and not built yet: nothing for a person to decide");
  assert.equal(d.track!.criteria, 5);
  db.close();
});

test("what to build next: what the branch changes comes before what only hasn't been checked here", async () => {
  const { nextToBuild } = await import("../src/newproject.ts");
  const track = { journeys: [{ name: "Buy", reqs: ["R-001", "R-002"] }] };
  const states = new Map([["R-001", "progress"], ["R-002", "progress"], ["R-003", "progress"]]);
  assert.deepEqual(nextToBuild(track, states), { id: "R-001", journey: "Buy" });
  assert.deepEqual(nextToBuild(track, states, ["R-002"]), { id: "R-002", journey: "Buy" });
  assert.deepEqual(nextToBuild(track, states, ["R-003"]), { id: "R-003", journey: "changed here" });
  assert.deepEqual(nextToBuild(track, new Map([["R-001", "progress"], ["R-002", "done"]]), ["R-002"]), { id: "R-001", journey: "Buy" });
});

test("journeys: a requirement can be moved into one, to another, and out", async () => {
  const { putInJourney } = await import("../src/newproject.ts");
  const { newReq } = await import("../src/reqs.ts");
  const r = mkdtempSync(join(tmpdir(), "cis-journey-"));
  newReq(r, { title: "Pay" });
  writeFileSync(join(r, "reqs/journeys.json"), JSON.stringify({ name: "Shop", journeys: [{ name: "Buy", reqs: [] }, { name: "Return", reqs: ["R-009"] }] }));
  const reqs = (j: { journeys: { reqs: string[] }[] }) => j.journeys.map((x) => x.reqs);
  assert.deepEqual(reqs(putInJourney(r, "R-001", "Buy")), [["R-001"], ["R-009"]]);
  assert.deepEqual(reqs(putInJourney(r, "R-001", "Return")), [[], ["R-009", "R-001"]]);
  assert.deepEqual(reqs(putInJourney(r, "R-001", "")), [[], ["R-009"]]);
  assert.throws(() => putInJourney(r, "R-001", "Gift"), /no journey named Gift/);
  assert.throws(() => putInJourney(r, "R-404", "Buy"), /no requirement/);
});
