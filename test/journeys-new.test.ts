/** Journeys that grow with the app: from the first feature of a new project on (src/journeyrun.ts, src/newproject.ts). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appData, walkedOf } from "../src/app.ts";
import { beforeAfter } from "../src/beforeafter.ts";
import { resolveRange } from "../src/card.ts";
import { changeView, renderChange } from "../src/change.ts";
import { build } from "../src/indexer.ts";
import { decideJourney, journeysCount, journeysView, renderJourneys, runJourneys } from "../src/journeyrun.ts";
import { stepName } from "../src/journeys.ts";
import * as N from "../src/newproject.ts";
import { initParsers } from "../src/parse.ts";
import { todos } from "../src/questions.ts";
import { readJunit, recordVerdicts, verdictWork } from "../src/reqs.ts";
import { screensOf } from "../src/screens.ts";
import { connect } from "../src/store.ts";
import { noBrowser, open } from "./helpers/browser.ts";
import { ORDER, pageOf, shop } from "./helpers/plantshop.ts";

await initParsers();
process.env.TMPDIR = mkdtempSync(join(tmpdir(), "cis-j-")); // copies left behind are looked for: only this file's

/** The shop as a project started from its requirements: agreed first, then built. */
function agreedFirst() {
  const r = join(mkdtempSync(join(tmpdir(), "cis-j-new-")), "shop");
  mkdirSync(r);
  execFileSync("git", ["init", "-q", "-b", "main", r]);
  N.initRepo(r);
  const git = (...a: string[]) => execFileSync("git", ["-C", r, ...a], { encoding: "utf8" });
  git("config", "user.name", "Pat");
  git("config", "user.email", "pat@example.com");
  N.describe(r, { description: "A plant shop. People put a plant in a cart and order it.", name: "Shop" });
  const of = (key: string, title: string, verify: string) => ({ key, title, outcome: `${title}.`, criteria: [{ text: `${title} works`, verify }] });
  assert.deepEqual(N.recordDraft(r, { journeys: [{ name: "Order a plant", reqs: [of("R1", "Fill a cart", "screen"), of("R2", "Place an order", "screen"), of("R3", "Count the orders", "test")] }], questions: [] }).errors, []);
  assert.ok(N.confirmNew(r).commit);
  return { r, git };
}

test("a new project: the first feature has no version before it, and its journey is still pictured", async () => {
  const { r, git } = agreedFirst();
  const made = shop({ "Order a plant": ORDER });
  git("switch", "-qc", "first");
  for (const f of readdirSync(made.r)) if (f !== ".git" && f !== ".gitignore") cpSync(join(made.r, f), join(r, f), { recursive: true });
  const res = await beforeAfter(r, { ...resolveRange(r), base: git("rev-parse", "main").trim() });
  assert.ok(res.notes.some((n) => /had no screens before/.test(n)));
  assert.deepEqual(res.screens.filter((c) => c.step).map((c) => [c.step!.say, c.verdict, !c.step!.stopped]).sort(), [["Go to the cart", "new", true], ["Open the shop", "new", true], ["Place the order", "new", true]]);
});

test("a new project: what was left open while building it is asked, though its words were agreed before", async () => {
  const { r, git } = agreedFirst();
  git("switch", "-qc", "first");
  const file = join(r, git("ls-files", "reqs/shop").split("\n").find((f) => f.includes("R-001"))!);
  writeFileSync(file, readFileSync(file, "utf8").trimEnd() + "\n\n## Left open\n\n- An empty shop says nothing. Should it?\n");
  writeFileSync(join(r, "package.json"), "{}\n");
  await build(r, {});
  const db = connect(r);
  try {
    const v = await changeView(r, db);
    assert.deepEqual(v.leftOpen.map((x) => [x.req, x.says]), [["R-001", "An empty shop says nothing. Should it?"]]);
    assert.match(renderChange(v), /Left open by whoever built it[^]*R-001 An empty shop[^]*Also changed, how the project is set up, run or tried: package\.json/);
    git("add", "-A");
    git("commit", "-qm", "built");
    git("switch", "-q", "main");
    git("merge", "-q", "first");
    git("switch", "-qc", "second");
    assert.deepEqual((await changeView(r, db)).leftOpen, [], "asked about on the change that wrote it down");
  } finally {
    db.close();
  }
});

test("journeys grow with the app: what nobody has a picture of is said, and only new steps are asked about", { skip: noBrowser() }, async () => {
  const { r, git } = agreedFirst();
  const made = shop();
  for (const f of readdirSync(made.r)) if (f !== ".git" && f !== ".gitignore") cpSync(join(made.r, f), join(r, f), { recursive: true });
  const config = (steps: object[]) => writeFileSync(join(r, "codeistory.shots.json"), JSON.stringify({ apps: { web: "http://localhost:1" }, compare: { start: "node cis-shop-server.mjs {port}" }, journeys: { "Order a plant": { steps } } }));
  const [open_, cart, order] = ORDER.steps;
  const two = [{ ...open_, for: "R-001" }, { ...cart, for: "R-001" }];
  config(two);
  writeFileSync(join(r, "shop.test.ts"), "// tests\n");
  // all three are built and proved, as far as the track can tell
  const using = async <T>(f: (db: ReturnType<typeof connect>) => T | Promise<T>) => { await build(r, {}); const db = connect(r); try { return await f(db); } finally { db.close(); } };
  const reqs = [["R-001", "screen", 1], ["R-002", "screen", 1], ["R-003", "test", 1]].map(([id, verify, proved]) => ({ id, title: `T ${id}`, of: 1, proved, flows: [], criteria: [{ verify }] })) as never[];
  const walked = () => using((db) => walkedOf(r, db, N.loadJourneys(r)!.journeys, reqs));
  const run = () => using((db) => runJourneys(r, db, { wait: 30 }));
  const first = await run();
  const w = await walked();
  assert.deepEqual(w.unseen, [{ id: "R-002", title: "T R-002", journey: "Order a plant" }], "one that nobody can see needs no picture");
  assert.deepEqual([w.pictures, w.walks.map((x) => [x.name, x.steps, x.ran, x.state])], [{ "R-001": "1-2.png" }, [["Order a plant", 2, true, "open"]]]);
  assert.equal((await using((db) => decideJourney(r, db, { name: "Order a plant", run: first.id, decision: "right" }))).state, "right");
  // which requirement a step shows isn't part of what was agreed
  config([{ ...open_ }, two[1]]);
  assert.equal((await using((db) => journeysView(r, db))).journeys[0].state, "right");
  // the picture of a step is something to judge its requirement by
  const work = await using((db) => verdictWork(r, db).items.filter((i) => i.criterion === "A1" && i.verify === "screen").map((i) => [i.req, i.captures!.map((c) => c.title)]));
  assert.deepEqual(work, [["R-001", ["Order a plant › Go to the cart"]]]);
  // the next feature adds its step
  config([...two, { ...order, for: "R-002" }]);
  await run();
  const j = (await using((db) => journeysView(r, db))).journeys[0];
  assert.deepEqual([j.state, j.gone, j.steps.map((s) => !!s.added)], ["open", 0, [false, false, true]]);
  assert.match(await using((db) => renderJourneys(r, journeysView(r, db))), /waiting for a person to say it's right: step 3 is new or changed since it was agreed/);
  assert.deepEqual((await walked()).unseen, []);
  const p = await open(r, "#journeys");
  try {
    await p.wait("the journey", `!!document.querySelector(".jrow")`);
    assert.match(await p.text(".jrow"), /You agreed to this journey before\. 1 step is new or changed, and marked\./);
    assert.match(await p.text(".jstep:last-child .jt"), /3 ?Place the order ?New/);
    await p.run(`void (location.hash = "#build")`);
    await p.wait("the track", `!!document.querySelector(".tcard")`);
    assert.match(await p.text(".journey"), /Clicked through: is it right\?/);
    assert.equal(await p.run(`document.querySelectorAll(".tcard img[src^='/journeys/']").length`), 2);
  } finally {
    await p.close();
  }
  // a step taken out of what was agreed is said too
  config([two[0]]);
  await run();
  const less = (await using((db) => journeysView(r, db))).journeys[0];
  assert.deepEqual([less.state, less.gone], ["open", 1]);
});

test("change: a new step is asked about with its journey, not on its own as well", async () => {
  const s = shop({ "Order a plant": { steps: ORDER.steps.slice(0, 2) } });
  s.write({ "app/page.tsx": pageOf("Cart") });
  s.config({ "Order a plant": ORDER, "Look around": { steps: [{ say: "Come in", open: "/" }] } });
  await s.go(["Order a plant"]);
  await beforeAfter(s.r, resolveRange(s.r));
  const sc = screensOf(s.r, []);
  const of = (n: string) => sc.journeys.find((j) => j.name === n)!.steps.map((x) => [x.say, x.how, x.whole]);
  assert.deepEqual(of("Order a plant").at(-1), ["Place the order", "new", true]);
  assert.ok(!sc.items.some((i) => i.screen === stepName("Order a plant", "Place the order")));
});

test("a rule about how a screen looks needs its picture checked, as well as a test that passes", async () => {
  const { r } = agreedFirst();
  const made = shop();
  for (const f of readdirSync(made.r)) if (f !== ".git" && f !== ".gitignore") cpSync(join(made.r, f), join(r, f), { recursive: true });
  const write = (p: string, t: string) => writeFileSync(join(r, p), t);
  const config = (steps?: object[]) => write("codeistory.shots.json", JSON.stringify({ ...(steps ? { apps: { web: "http://localhost:1" } } : {}), compare: { start: "node cis-shop-server.mjs {port}" }, ...(steps ? { journeys: { "Order a plant": { steps } } } : {}) }));
  write("shop.test.ts", 'import { test } from "node:test"; import assert from "node:assert";\ntest("R-001/A1 a cart is filled", () => { assert.equal(1 + 1, 2); });\n');
  const using = async <T>(f: (db: ReturnType<typeof connect>) => T | Promise<T>) => { await build(r, {}); const db = connect(r); try { return await f(db); } finally { db.close(); } };
  const passes = () => using((db) => { write("junit.xml", '<testsuite><testcase classname="shop" name="R-001/A1 a cart is filled"/></testsuite>'); readJunit(r, [join(r, "junit.xml")], db); });
  const now = () => using(async (db) => { const q = (await appData(r, db)).reqs[0], c = q.criteria[0]; return [c.state, c.why, q.why]; });
  const look = (verdict: "pass" | "fail") => using((db) => recordVerdicts(r, db, { verdicts: [{ req: "R-001", criterion: "A1", verdict, reason: "The cart has the plant in it", citations: [] }] }));
  const waits = () => using((db) => verdictWork(r, db).items.filter((i) => i.req === "R-001").length);
  const [open_, cart] = ORDER.steps;

  // where no pictures are taken, a test is all there can be
  config();
  await passes();
  assert.equal((await now())[0], "done");
  config([open_, { ...cart, for: "R-001" }]);
  assert.deepEqual(await now(), ["progress", "its test passes, and there's no picture of it yet", "built; A1 still needs its picture checked"]);
  await using((db) => runJourneys(r, db, { wait: 30 }));
  assert.deepEqual([(await now())[1], await waits()], ["its test passes, and nobody has checked its picture against these words yet", 1]);
  assert.deepEqual((await look("pass")).errors, []);
  assert.deepEqual([(await now())[0], await waits()], ["done", 0]);
  // code that changed and shows the same, or a step put in before it, doesn't ask again
  write("app/cart/page.tsx", "// tidied\n" + readFileSync(join(r, "app/cart/page.tsx"), "utf8"));
  config([open_, { say: "Look around", open: "/thanks" }, { say: "Come back", open: "/" }, { ...cart, for: "R-001" }]);
  await using((db) => runJourneys(r, db, { wait: 30 }));
  await passes();
  assert.deepEqual([(await now())[0], await waits()], ["done", 0]);
  // one that comes out differently does
  write("app/cart/page.tsx", pageOf("Order now"));
  await using((db) => runJourneys(r, db, { wait: 30 }));
  await passes();
  assert.deepEqual([(await now())[0], await waits()], ["progress", 1]);
  await look("fail");
  assert.equal((await now())[0], "broken", "a passing test doesn't outweigh what the picture shows");
});

test("a journey somebody sent back is theirs to look at again once it looks different", async () => {
  const s = shop();
  const say = async (decision: string, note?: string, met?: string[]) => s.using((db) => decideJourney(s.r, db, { name: "Order a plant", run: journeysView(s.r, db).run!.id, decision, note, met }));
  const now = async () => { const j = (await s.view()).journeys[0]; return [j.state, j.back, j.steps.filter((x) => x.differs).map((x) => x.n), j.asks]; };
  const todo = async () => (await s.using((db) => todos(s.r, db))).map((t) => [t.text.replace(/^.*: /, ""), t.done]);
  await s.go();
  await say("wrong", "The button should say Order now");
  await s.go();
  assert.deepEqual(await now(), ["sent back", null, [], ["The button should say Order now"]], "the same pictures again: nothing to look at");
  assert.deepEqual(await todo(), [["The button should say Order now", false]]);
  s.write({ "app/cart/page.tsx": pageOf("Order it") });
  await s.go();
  assert.deepEqual(await now(), ["open", "Pat", [2], ["The button should say Order now"]]);
  assert.deepEqual(await todo(), [["The button should say Order now", true]]);
  assert.equal(await s.using((db) => journeysCount(s.r, db)!.open), 1);
  assert.match(renderJourneys(s.r, await s.view()), /looks different since Pat sent it back \(step 2\): waiting for a person/);
  // still not it, and something else: both stand, until there's something new to see
  await say("wrong", "And say what it costs");
  assert.deepEqual(await now(), ["sent back", null, [], ["The button should say Order now", "And say what it costs"]]);
  s.write({ "app/cart/page.tsx": pageOf("Order now") });
  await s.go();
  await say("right", undefined, ["The button should say Order now"]);
  assert.deepEqual(await now(), ["right", null, [], ["And say what it costs"]], "fine as it is, and that's still to do");
});
