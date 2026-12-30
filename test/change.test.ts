/** One page for a change: its words and screens, and who asked for each. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { accept } from "../src/accept.ts";
import { appData } from "../src/app.ts";
import { renderChange } from "../src/change.ts";
import { change, page } from "./helpers/screens.ts";

test("change: words and screens on one list; the screens nobody asked for come first, and say why", async () => {
  const s = await change();
  s.edit(s.REQ, "answers 403 and the item stays", "answers 404");
  for (const p of ["index", "items", "remove"]) s.edit(`pages/${p}.tsx`, "<p>", "<p>New. ");
  await s.index();
  assert.equal((await s.view()).screens.state, "none", "nothing photographed yet, and it says so");
  s.shoot({ "/": [10, 90], "/items": [10, 90], "/remove": [10, 90], "/about": [10, 10] });
  const v = await s.view();
  assert.equal(v.screens.state, "ready");
  assert.deepEqual(v.screens.items.map((x) => [x.screen, x.asked.join()]), [["/", ""], ["/items", ""], ["/remove", "R-001"]]);
  assert.match(v.screens.items[0].why, /No requirement covers this screen/);
  assert.match(v.screens.items[1].why, /R-002 covers this screen, and its words didn't change/);
  assert.deepEqual(v.screens.same, ["/about"]);
  assert.deepEqual(v.words.map((w) => [w.req.id, w.agreed, w.changed.map((c) => c.id).join()]), [["R-001", false, "A1"]]);
  assert.equal(v.open, 4);
  const text = renderChange(v);
  assert.ok(text.indexOf("Nobody asked for this") < text.indexOf("R-001"), text);
  const d = await s.using((db) => appData(s.dir, db));
  assert.equal(d.change?.open, 4);
  assert.match(d.inbox.find((i) => i.kind === "change")!.title, /3 screens/);
  assert.match(d.inbox.find((i) => i.kind === "change")!.sub, /2 nobody asked for/);
});

test("change: a refactor shows nothing to decide; an error, a skipped screen or no setup is never 'the same'", async () => {
  const s = await change();
  s.edit("src/unrelated.js", "1", "1 + 0");
  await s.index();
  s.shoot({ "/": [10, 10], "/items": [10, 10], "/remove": [10, 10] });
  let v = await s.view();
  assert.deepEqual([v.open, v.words.length, v.screens.items.length, v.screens.same.length], [0, 0, 0, 3]);
  assert.match(renderChange(v), /All 3 screens look the same when opened/);
  assert.equal((await s.using((db) => appData(s.dir, db))).inbox.filter((i) => i.kind === "change").length, 0);
  s.shoot({ "/": [10, 10] }, ["/"]);
  v = await s.view();
  assert.match(renderChange(v), /Only \/ was looked at/);
  rmSync(join(s.dir, "codeistory.shots.json"));
  rmSync(join(s.dir, ".codeistory/before-after"), { recursive: true });
  v = await s.view();
  assert.equal(v.screens.state, "unset");
  assert.match(renderChange(v), /Screens weren't looked at/);
});

test("change: new and removed screens are agreed to as well; agreeing to words is to the words on the page", async () => {
  const s = await change();
  s.edit(s.REQ, "answers 403", "answers 404");
  s.write("pages/new.tsx", page("New", "New"));
  rmSync(join(s.dir, "pages/index.tsx"));
  await s.index();
  s.shoot({ "/": [10, null], "/new": [null, 90] });
  assert.deepEqual((await s.view()).screens.items.map((x) => [x.screen, x.verdict]).sort(), [["/", "removed"], ["/new", "new"]]);
  await s.decide("/", "agreed");
  await s.decide("/new", "agreed");
  let v = await s.view();
  assert.equal(v.open, 1);
  const seen = v.words[0].req;
  s.edit(s.REQ, "answers 404", "answers 410");
  assert.throws(() => s.using((db) => accept(s.dir, db, "R-001", seen)), /changed since you opened/);
  v = await s.view();
  s.using((db) => accept(s.dir, db, "R-001", v.words[0].req));
  v = await s.view();
  assert.deepEqual([v.open, v.words[0].agreed], [0, true]);
  assert.ok(existsSync(join(s.dir, "reqs/agreed")));
});

test("change: says which ticket asked, from the branch, its commits or the requirement; never a guess", async () => {
  const s = await change();
  const git = (...a: string[]) => execFileSync("git", ["-C", s.dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "ignore" });
  s.edit("src/unrelated.js", "1", "1 + 0");
  await s.index();
  assert.equal((await s.view()).tickets, null, "this repo doesn't use tickets: nothing to say");
  // a changed requirement that came from a ticket
  s.edit(s.REQ, "status: confirmed", "status: confirmed\nsource: jira PAY-7\nurl: https://x.atlassian.net/browse/PAY-7");
  let v = await s.view();
  assert.deepEqual(v.tickets, [], "its words didn't change");
  assert.match(renderChange(v), /No ticket is named in this branch or its commits/);
  s.edit(s.REQ, "answers 403", "answers 404");
  v = await s.view();
  assert.deepEqual(v.tickets!.map((t) => [t.key, t.url, t.reqs]), [["PAY-7", "https://x.atlassian.net/browse/PAY-7", ["R-001"]]]);
  // named in a commit: a closing word for an issue number, any mention of a tracker key
  git("commit", "-aqm", "PAY-12: tidy, fixes #9 (see #4)");
  v = await s.view();
  assert.deepEqual(v.tickets!.map((t) => t.key), ["#9", "PAY-12", "PAY-7"]);
  assert.match(renderChange(v), /Asked for in #9, PAY-12, PAY-7 \S/);
});

test("change: words already on main that nobody agreed to are shown, not just asked about; and marking it changed keeps them", async () => {
  const { shop } = await import("./helpers/shop.ts");
  const { changeView } = await import("../src/change.ts");
  const { loadReqs, setStatus } = await import("../src/reqs.ts");
  const s = await shop();
  // reworded straight on main, by someone who didn't ask
  s.edit(s.REQ, "answers 403 and the item stays", "answers 404 and the item stays");
  s.git("add", "-A");
  s.git("commit", "-qm", "reword");
  s.git("checkout", "-qb", "other");
  s.write("reqs/shop/R-002-list.md", "---\nid: R-002\ntitle: List your items\nstatus: proposed\nflows: []\n---\nYou see what's yours.\n\n## Acceptance\n\n- **A1** The list has your items only\n  - verify: test\n");
  s.git("add", "-A");
  await s.index();
  const v = await s.using((db) => changeView(s.dir, db));
  assert.equal(v.as, "Pat");
  const w = v.words.find((x) => x.req.id === "R-001")!;
  assert.deepEqual([w.agreed, w.changed.length, w.waiting.map((c) => c.id)], [false, 0, ["A1"]]);
  assert.match(renderChange(v), /Not changed here\. Already on main.*\n  A1: .*\[-403 ?-\]\{\+404 ?\+\}/);
  assert.match(renderChange(v), /saved under the name git has: Pat\./);
  assert.match(renderChange(v), /2 to answer, 1 about words already on main/);
  assert.deepEqual(v.words.find((x) => x.req.id === "R-002")!.waiting, []);
  s.using((db) => setStatus(s.dir, db, "R-001", "changed"));
  assert.equal(loadReqs(s.dir)[0].status, "changed");
  assert.deepEqual(s.req().unagreed, ["A1"], "still said after its file reads changed");
  await s.using((db) => accept(s.dir, db, "R-001"));
  assert.deepEqual(s.req().unagreed, []);
});

test("change: a screen two requirements cover is filed under the one reworded here, not one that was waiting before", async () => {
  const { askers } = await import("../src/screens.ts");
  const { missingEnv } = await import("../src/shots.ts");
  const r = (id: string, here: boolean) => ({ id, title: id, flows: [], changed: true, here, planned: null });
  assert.deepEqual(askers([r("R-001", false), r("R-002", true), r("R-003", true)], false, []).map((x) => x.id), ["R-002", "R-003", "R-001"]);
  // what the pictures need from the environment, all of it before any work
  const s = await change();
  const cfg = { apps: {}, params: { id: "$ITEM" }, login: { fields: { "#pw": "$SHOP_PW" } }, api: { headers: { a: "$ONLY_API" } } } as never;
  s.write(".env", "OTHER=1\nSHOP_PW=secret-value\n");
  const says = missingEnv(s.dir, cfg, { ITEM: "1" })!;
  assert.match(says, /uses \$SHOP_PW, which isn't set.*\.env has it/);
  assert.doesNotMatch(says, /secret-value|ONLY_API/);
  assert.equal(missingEnv(s.dir, cfg, { ITEM: "1", SHOP_PW: "x" }), null);
});

test("change: a screen that serves two requirements is shown under one, and the other says where", async () => {
  const s = await change();
  s.edit(s.REQ, "answers 403 and the item stays", "answers 404");
  s.edit("reqs/shop/R-002-list.md", "  - screen /items", "  - screen /items\n  - screen /remove");
  s.edit("reqs/shop/R-002-list.md", "Every item is on the list", "Every item is on the list, and removed ones aren't");
  s.edit("pages/remove.tsx", "<p>", "<p>New. ");
  await s.index();
  s.shoot({ "/": [10, 10], "/items": [10, 10], "/remove": [10, 90] });
  const v = await s.view();
  assert.deepEqual(v.screens.items.map((x) => [x.screen, x.asked.length]), [["/remove", 2]]);
  const [first, second] = v.screens.items[0].asked;
  const under = (id: string) => renderChange(v).split(/\n\n/).find((x) => x.startsWith(id))!;
  assert.match(under(first), /· \/remove/);
  assert.ok(under(second).includes(`also changes /remove, under ${first}`), under(second));
  assert.ok(!under(first).includes("also changes"));
});

test("help: one command's own lines, and all of it for a name that isn't one", async () => {
  const { helpFor } = await import("../src/main.ts");
  assert.match(helpFor(["todo"]), /^Usage: .*\n\n  todo  [^\n]*$/);
  assert.match(helpFor(["reqs", "change"]), /\n\n  reqs confirm\|change\|reject <id>[^\n]*$/);
  assert.match(helpFor(["reqs", "R-001"]), /reqs draft[^]*reqs verify/);
  assert.equal(helpFor(["nope"]), "");
});

test("change: a rule written here that fails isn't called agreed", async () => {
  const { shop } = await import("./helpers/shop.ts");
  const { changeView } = await import("../src/change.ts");
  const s = await shop();
  s.git("checkout", "-qb", "x");
  s.write(s.REQ, `${readFileSync(join(s.dir, s.REQ), "utf8").trimEnd()}\n- **A2** A very long id is refused with 414.\n  - verify: test\n`);
  s.write("test/long.test.js", 'import { test } from "node:test";\nimport assert from "node:assert";\nimport { deleteItem } from "../src/items.js";\ntest("R-001/A2 a very long id is refused", () => {\n  assert.equal(deleteItem("ann", "ann-" + "1".repeat(99)).status, 414);\n});\n');
  await s.index();
  s.run();
  s.read();
  let [b] = (await s.using((db) => changeView(s.dir, db))).broken;
  assert.deepEqual([b.ids, b.fresh, b.unagreed], [["A2"], true, "A2 is new here, so nobody has agreed to it yet."]);
  const text = () => s.using(async (db) => renderChange(await changeView(s.dir, db)));
  assert.match(await text(), /Written here, and doesn't work yet\n/);
  assert.doesNotMatch(await text(), /Agreed, and doesn't hold now/);
  s.edit("src/compare.js", 'id.startsWith(user + "-")', "true");
  await s.index();
  s.run();
  s.read();
  [b] = (await s.using((db) => changeView(s.dir, db))).broken;
  assert.deepEqual([b.ids, b.fresh], [["A1", "A2"], false]);
  assert.match(await text(), /Agreed, and doesn't hold now[^]*A2 is new here/);
});

test("change: what to settle before it goes out is what's wrong, unfinished or marked by its builder, never what's only not agreed", async () => {
  const { toSettle } = await import("../src/change.ts");
  type V = Parameters<typeof toSettle>[0];
  const none: V = { broken: [], tried: [], decided: [], sentBack: 0, leftOpen: [], stored: [] };
  assert.deepEqual(toSettle(none), []);
  const rule = (ids: string[], more = {}) => ({ req: "R-001", title: "Cart", why: "", because: [], ids, fresh: false, retested: false, unagreed: null, ...more });
  const open = (first: boolean) => ({ req: "R-001", title: "Cart", text: "x", says: "x", first });
  assert.deepEqual(toSettle({ ...none, broken: [rule(["A1", "A2"]), rule([]), rule(["A3"], { retested: true }), rule(["A4"], { fresh: true })], leftOpen: [open(true), open(false)], tried: [{ name: "a", status: "pass" }, { name: "b", status: null }] }), [
    { what: "An agreed rule passes only because the test for it was changed: is it still kept?", at: "retested", who: "you" },
    { what: "A question to decide: whoever built it says it would hurt people who already use it", at: "first", who: "you" },
    { what: "3 rules agreed before don't hold now", at: "broken", who: "builder" },
    { what: "A new rule doesn't work yet", at: "fresh", who: "builder" },
  ]);
  assert.deepEqual(toSettle({ ...none, unseen: [{ id: "R-002", title: "Order" }] }), [{ what: "Something new is in no journey, so there's no picture of anybody using it: R-002 Order", at: "R-002", who: "builder" }]);
  assert.deepEqual(toSettle({ ...none, sentBack: 2, tried: [{ name: "a", status: "fail" }] }).map((x) => [x.at, x.who]), [["meet", "builder"], ["todo", "builder"]]);
});
