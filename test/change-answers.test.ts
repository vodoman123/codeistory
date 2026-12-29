/** Agreeing to a screen, or sending it back: only ever the picture that was shown. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderChange } from "../src/change.ts";
import { todos } from "../src/questions.ts";
import { linesOnly } from "../src/beforeafter.ts";
import { decideScreen } from "../src/screens.ts";
import { change } from "./helpers/screens.ts";

test("change: agreeing to a screen is agreeing to that picture; a new picture asks again, only for that screen", async () => {
  const s = await change();
  for (const p of ["index", "items"]) s.edit(`pages/${p}.tsx`, "<p>", "<p>New. ");
  await s.index();
  s.shoot({ "/": [10, 90], "/items": [10, 90] });
  await s.decide("/", "agreed");
  await s.decide("/items", "agreed");
  assert.deepEqual(await s.asked(), [["/", "", "agreed"], ["/items", "", "agreed"]]);
  assert.equal((await s.view()).open, 0);
  const recs = readdirSync(join(s.dir, "reqs/agreed")).map((f) => JSON.parse(readFileSync(join(s.dir, "reqs/agreed", f), "utf8"))).filter((a) => a.kind === "screen");
  assert.deepEqual(recs.map((a) => [a.subject, a.by, a.for]).sort(), [["shop /", "Pat", []], ["shop /items", "Pat", []]]);
  assert.ok(!readdirSync(join(s.dir, "reqs/agreed")).some((f) => !f.endsWith(".json")), "no picture is put in the repo");
  // committed and photographed again: the same pictures are still agreed
  s.git("add", "-A");
  s.git("commit", "-qm", "agreed");
  s.shoot({ "/": [10, 90], "/items": [10, 90] });
  assert.equal((await s.view()).open, 0);
  // one changes again
  s.edit("pages/items.tsx", "New. ", "Newer. ");
  await s.index();
  s.shoot({ "/": [10, 90], "/items": [10, 200] });
  assert.deepEqual(await s.asked(), [["/items", "", "open"], ["/", "", "agreed"]]);
  // back to one agreed earlier isn't agreed now: the newest answer counts
  await s.decide("/items", "agreed");
  s.shoot({ "/": [10, 90], "/items": [10, 90] });
  assert.deepEqual((await s.asked())[0], ["/items", "", "open"]);
});

test("change: the code moves on after the pictures: they're shown as old, and can't be agreed to", async () => {
  const s = await change();
  s.edit("pages/index.tsx", "<p>", "<p>New. ");
  await s.index();
  s.shoot({ "/": [10, 90] });
  const seen = (await s.view()).screens.items[0];
  s.edit("src/unrelated.js", "1", "2");
  let v = await s.view();
  assert.equal(v.screens.state, "stale");
  assert.match(v.screens.why, /src\/unrelated\.js changed/);
  assert.throws(() => s.using((db) => decideScreen(s.dir, db, { subject: seen.subject, print: seen.print, decision: "agreed" })), /take the pictures again/i);
  // a test, a requirement or a doc doesn't change what the app looks like
  s.edit("src/unrelated.js", "2", "1");
  s.write("notes.md", "x");
  s.edit("test/items.test.js", "bob", "eve");
  v = await s.view();
  assert.equal(v.screens.state, "ready", v.screens.why);
  // and a picture other than the one on the page is refused
  assert.throws(() => s.using((db) => decideScreen(s.dir, db, { subject: seen.subject, print: "other", decision: "agreed" })), /changed since you opened/);
});

test("change: 'not this' needs a reason, reaches the agent, and is settled when the screen changes back", async () => {
  const s = await change();
  s.edit("pages/items.tsx", "<p>", "<p>New. ");
  await s.index();
  s.shoot({ "/items": [10, 90] });
  await assert.rejects(s.decide("/items", "sent back", " "), /say what's wrong/);
  await s.decide("/items", "sent back", "Keep the old heading");
  let v = await s.view();
  assert.deepEqual([v.screens.items[0].state, v.screens.items[0].note, v.open], ["sent back", "Keep the old heading", 0]);
  assert.match(renderChange(v), /Keep the old heading/);
  const work = () => s.using((db) => todos(s.dir, db)).map((t) => [t.kind, t.text, t.done]);
  assert.deepEqual(work(), [["fix", "/items: Keep the old heading", false]]);
  // the same as the branch it's compared with, and that's what was refused: not put right
  s.shoot({ "/items": [90, 90] });
  assert.deepEqual(work(), [["fix", "/items: Keep the old heading", false]]);
  // something else came out: a person looks again, and sees what they said
  s.shoot({ "/items": [10, 120] });
  v = await s.view();
  assert.deepEqual([v.screens.items[0].state, v.screens.items[0].asks], ["open", ["Keep the old heading"]]);
  // agreeing to that doesn't settle what was asked, unless the person says so
  await s.decide("/items", "agreed");
  v = await s.view();
  assert.deepEqual([v.screens.items[0].state, v.screens.items[0].asks, v.open], ["agreed", ["Keep the old heading"], 0]);
  assert.match(renderChange(v), /still to do: Keep the old heading/);
  assert.deepEqual(work(), [["fix", "/items: Keep the old heading", false]]);
  // a second thing asked doesn't replace the first
  s.shoot({ "/items": [10, 150] });
  await s.decide("/items", "sent back", "And make it bigger");
  assert.deepEqual(work().map((t) => t[1]), ["/items: Keep the old heading", "/items: And make it bigger"]);
  s.shoot({ "/items": [10, 180] });
  await s.decide("/items", "agreed", undefined, ["And make it bigger"]);
  assert.deepEqual(work(), [["fix", "/items: Keep the old heading", false]]);
  s.git("checkout", "-q", "main", "--", "pages/items.tsx");
  s.edit("pages/index.tsx", "<p>", "<p>New. ");
  s.shoot({ "/items": [10, 10] });
  assert.deepEqual(work(), [["fix", "/items: Keep the old heading", true]]);
});

test("change: a note beside Agree is still to do, and 'not this' can say what was asked before is done", async () => {
  const s = await change();
  s.edit("pages/items.tsx", "<p>", "<p>New. ");
  await s.index();
  s.shoot({ "/items": [10, 90] });
  const work = () => s.using((db) => todos(s.dir, db)).filter((t) => !t.done).map((t) => t.text);
  await s.decide("/items", "agreed", "Say when it runs out");
  let v = await s.view();
  assert.deepEqual([v.screens.items[0].state, v.screens.items[0].asks, v.open], ["agreed", ["Say when it runs out"], 0]);
  assert.deepEqual(work(), ["/items: Say when it runs out"]);
  // it came back different: that part is done, and something else is wrong
  s.shoot({ "/items": [10, 120] });
  await s.decide("/items", "sent back", "Too long now", ["Say when it runs out"]);
  assert.deepEqual(work(), ["/items: Too long now"]);
  v = await s.view();
  assert.deepEqual([v.screens.items[0].state, v.screens.items[0].asks], ["sent back", []]);
  // and what was never asked can't be called done
  s.shoot({ "/items": [10, 150] });
  await s.decide("/items", "agreed", undefined, ["Something else"]);
  assert.deepEqual(work(), ["/items: Too long now"]);
});

test("change: a screen is called what people call it, with its address beside it", async () => {
  const s = await change();
  const file = join(s.dir, "codeistory.shots.json");
  const cfg = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...cfg, screens: { "/items": { name: "Your items" } } }));
  s.edit("pages/items.tsx", "<p>", "<p>New. ");
  await s.index();
  s.shoot({ "/": [10, 10], "/items": [10, 90] });
  const v = await s.view();
  assert.deepEqual([v.screens.items[0].called, v.screens.same], ["Your items", ["/"]]);
  assert.match(renderChange(v), /Your items \(\/items\)/);
  await s.decide("/items", "sent back", "Too long");
  assert.deepEqual((await s.view()).todos.map((t) => t.text), ["Your items: Too long"]);
});

test("change: what a screen no longer says is listed, even when its picture is about something else", async () => {
  const s = await change();
  s.edit("pages/items.tsx", "<p>", "<p>New. ");
  s.shoot({ "/items": [10, 90] }, undefined, { "/items": [["Your plan", "10 h", "Online ordering", "Online ordering"], ["Your plan", "14 h", "Online ordering"]] });
  const v = await s.view();
  assert.deepEqual([v.screens.items[0].gone, v.screens.items[0].came], [["10 h", "Online ordering"], ["14 h"]]);
  assert.match(renderChange(v), /No longer says “10 h”, “Online ordering”\n {6}Now says “14 h”/);
  // a clock or a random quote, different each time the screen is opened, isn't what the change did
  const t = (words: string[], wordsAgain: string[]) => ({ screen: "/", file: null, words, wordsAgain });
  assert.deepEqual(linesOnly(t(["Hi", "Tip: rest"], ["Hi", "Tip: walk"]), t(["Hi", "Tip: eat"], ["Hi", "Tip: rest"])), []);
});

test("change: what was left open is asked, and an answer or leaving it settles it", async () => {
  const { shop } = await import("./helpers/shop.ts");
  const { changeView, renderChange } = await import("../src/change.ts");
  const { settleOpen } = await import("../src/accept.ts");
  const { loadReqs, parseReq, renderReq } = await import("../src/reqs.ts");
  const s = await shop();
  s.git("checkout", "-qb", "x");
  const file = readFileSync(join(s.dir, s.REQ), "utf8");
  s.write(s.REQ, `${file.replace("and the item stays", "and says why").trimEnd()}\n\n## Left open\n\n- The owner isn't told. Should they get\n  an email?\n- Two people can delete at once\n`);
  await s.index();
  const view = () => s.using((db) => changeView(s.dir, db));
  const v = await view();
  assert.deepEqual(v.leftOpen.map((x) => x.text), ["The owner isn't told. Should they get an email?", "Two people can delete at once"]);
  assert.match(renderChange(v), /Left open by whoever built it[^]*\? R-001 Two people can delete at once/);
  const text = renderReq(loadReqs(s.dir)[0]);
  assert.equal(renderReq(parseReq(text, "x")), text, "kept when the file is written again");
  s.using((db) => settleOpen(s.dir, db, "R-001", "The owner isn't told. Should they get an email?", "Yes, one a day"));
  s.using((db) => settleOpen(s.dir, db, "R-001", "Two people can delete at once", ""));
  const r = loadReqs(s.dir)[0];
  assert.equal(r.leftOpen, undefined);
  assert.deepEqual(r.decided!.map((l) => l.replace(/[\d-]{10}\)$/, "DAY)")), ["The owner isn't told. Should they get an email? **Yes, one a day** (Pat, DAY)", "Two people can delete at once **Leave it as it is** (Pat, DAY)"]);
  assert.equal(renderReq(parseReq(renderReq(r), "x")), renderReq(r));
  assert.throws(() => s.using((db) => settleOpen(s.dir, db, "R-001", "Two people can delete at once", "")), /isn't open any more/);
  assert.deepEqual((await view()).leftOpen, []);
  // what would hurt people on the day it goes out comes first, and is settled by the words in the file
  const item = "**Before it goes out:** offers already sent run out that day. Should they?";
  s.write(s.REQ, `${readFileSync(join(s.dir, s.REQ), "utf8").trimEnd()}\n\n## Left open\n\n- Nobody is told\n- ${item}\n`);
  await s.index();
  const w = await view();
  assert.deepEqual(w.leftOpen.map((x) => [x.first, x.says]), [[true, "Offers already sent run out that day. Should they?"], [false, "Nobody is told"]]);
  assert.match(renderChange(w), /To decide before it goes out\n  ! R-001 Offers already sent[^]*Left open by whoever built it[^]*\? R-001 Nobody is told/);
  s.using((db) => settleOpen(s.dir, db, "R-001", w.leftOpen[0].text, "Give them 14 days"));
  assert.deepEqual((await view()).leftOpen.map((x) => x.says), ["Nobody is told"]);
});

test("change: every answer to what was left open stays on the list until a proved rule says it", async () => {
  const { shop } = await import("./helpers/shop.ts");
  const { changeView, renderChange } = await import("../src/change.ts");
  const { settleOpen, sendBack, askAgain, readDecided } = await import("../src/accept.ts");
  const { todos } = await import("../src/questions.ts");
  const s = await shop();
  s.git("checkout", "-qb", "x");
  s.write(s.REQ, `${readFileSync(join(s.dir, s.REQ), "utf8").replace("and the item stays", "and says why").trimEnd()}\n\n## Left open\n\n- One?\n- Two?\n- Three?\n- Four?\n`);
  await s.index();
  const view = () => s.using((db) => changeView(s.dir, db));
  const say = (q: string, a: string) => s.using((db) => settleOpen(s.dir, db, "R-001", q, a));
  say("One?", "Yes, on\nthe **first** day");
  say("Two?", "No (never), not at all");
  say("Three?", "");
  const v = await view();
  assert.deepEqual(v.decided.map((x) => [x.question, x.answer, x.todo?.done]), [["One?", "Yes, on the first day", false], ["Two?", "No (never), not at all", false], ["Three?", null, undefined]], "the second answer doesn't take the first one's place");
  assert.match(renderChange(v), /2 decided and not built yet[^]*Decided, and not built yet\n  ○ R-001 One\?[^]*Left as it is\n  · R-001 Three\?/);
  assert.equal(v.sentBack, 0, "an answer isn't a refusal");
  // any other change in the code settles nothing; naming a rule nobody proved doesn't either
  s.edit("src/items.js", "not yours", "not yours!");
  const name = (rule: string) => s.write(s.REQ, readFileSync(join(s.dir, s.REQ), "utf8").replace(/(One\?.*\))( → .*)?$/m, `$1 → ${rule}`));
  name("A99");
  await s.index();
  assert.deepEqual((await view()).decided.map((x) => x.todo?.done), [false, false, undefined]);
  askAgain(s.dir, "R-001", "Three?");
  assert.deepEqual((await view()).leftOpen.map((x) => x.says), ["Four?", "Three?"]);
  assert.equal(readDecided("**Why** not? **Yes** (Pat, 2026-05-04)")?.answer, "Yes", "a question's own bold is never read as the answer");
  assert.deepEqual(readDecided("Why not? **Yes** (Pat (the owner), 2026-05-04) → A6, R-012/A7"), { question: "Why not?", answer: "Yes", by: "Pat (the owner)", at: "2026-05-04", rules: ["A6", "R-012/A7"] });
  // two things sent back about one requirement are two things to do
  s.using((db) => sendBack(s.dir, db, "R-001", "Wrong colour"));
  s.using((db) => sendBack(s.dir, db, "R-001", "Wrong place"));
  assert.deepEqual(s.using((db) => todos(s.dir, db)).filter((t) => t.why === "sent back").map((t) => [t.text, t.done]), [["R-001: Wrong colour", false], ["R-001: Wrong place", false]]);
});
