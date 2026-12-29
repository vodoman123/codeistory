/** Journeys: clicked through on demo data only, twice, and before and after a change (src/journeys.ts, src/journeyrun.ts). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeAfter, renderBeforeAfter, report } from "../src/beforeafter.ts";
import { resolveRange } from "../src/card.ts";
import { renderChange } from "../src/change.ts";
import { onlyDemo, outside, outsideLines } from "../src/demodata.ts";
import { build } from "../src/indexer.ts";
import { decideJourney, journeysView, renderJourneys, runJourneys } from "../src/journeyrun.ts";
import { journeysOf, stepName } from "../src/journeys.ts";
import { cloneFolder, copyRepo } from "../src/noticed.ts";
import { initParsers } from "../src/parse.ts";
import { writePng } from "../src/png.ts";
import { todos } from "../src/questions.ts";
import { saveShots } from "../src/shots.ts";
import { connect } from "../src/store.ts";
import { importShots } from "../src/testshots.ts";
import { noBrowser, open } from "./helpers/browser.ts";
import { change } from "./helpers/screens.ts";

await initParsers();
process.env.TMPDIR = mkdtempSync(join(tmpdir(), "cis-j-")); // copies left behind are looked for: only this file's

/** A shop that keeps its orders in a file, and stands in for a browser unless there's a real one. */
const SERVER = `import http from "node:http"; import fs from "node:fs";
const words = (f) => fs.readFileSync(f, "utf8").match(/"([^"]*)"/)[1];
http.createServer((q, s) => {
  if (q.method === "POST") { fs.appendFileSync("orders.txt", "x"); s.statusCode = 303; s.setHeader("location", "/thanks"); return s.end(); }
  const n = fs.existsSync("orders.txt") ? fs.readFileSync("orders.txt", "utf8").length : 0;
  const html = q.url === "/" ? '<h1>Shop</h1><a href="/cart">' + words("app/page.tsx") + "</a><a href='/cart'>Twice</a><a href='/cart'>Twice</a>"
    : q.url === "/cart" ? '<h1>Cart</h1><form method="post" action="/order"><button>' + words("app/cart/page.tsx") + "</button></form>"
    : q.url === "/thanks" ? "<h1>Thank you</h1><p>Order " + n + "</p>" + (process.env.MODE ? "<p>" + process.env.MODE + "</p>" : "") : null;
  s.statusCode = html ? 200 : 404; s.setHeader("content-type", "text/html"); s.end(html ?? "no");
}).listen(process.argv[2]);`;
const BROWSER = `import { writeFileSync } from "node:fs";
import { writePng } from ${JSON.stringify(new URL("../src/png.ts", import.meta.url).href)};
const text = (h) => h.replace(/<\\/(h1|a|p|button)>/g, "\\n").replace(/<[^>]*>/g, "");
function page() {
  let html = "", at = "";
  const go = async (u, o) => { const r = await fetch(u, o); html = await r.text(); at = r.url; return { status: () => r.status }; };
  const found = (re, words, exact) => ({ all: async () => [...html.matchAll(re)].filter((m) => (exact ? m[2] === words : m[2].toLowerCase().includes(words.toLowerCase()))).map((m) => ({ isVisible: async () => true, click: async () => go(new URL(m[1], at), { method: m[0].startsWith("<form") ? "POST" : "GET" }) })) });
  const none = { all: async () => [] };
  return { on() {}, goto: (u) => go(u), async waitForLoadState() {}, waitForTimeout: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 400))), viewportSize: () => null, url: () => at, title: async () => "",
    getByRole: (r, o) => (r === "link" ? found(/<a href=['"]([^'"]*)['"]>([^<]*)/g, o.name, o.exact) : r === "button" ? found(/<form method="post" action="([^"]*)"><button>([^<]*)/g, o.name, o.exact) : none),
    getByLabel: () => none, getByText: (t) => ({ ...none, filter: () => ({ first: () => ({ waitFor: async () => { if (!text(html).includes(t)) throw new Error("no"); } }) }) }),
    evaluate: async (s) => (s === "document.body.innerText" ? text(html) : /querySelectorAll\\('button/.test(s) ? [...html.matchAll(/<(?:a|button)[^>]*>([^<]*)/g)].map((m) => m[1]) : 0),
    async screenshot({ path }) { const b = writePng({ width: 40, height: 40, data: Buffer.alloc(6400, Buffer.from(html)) }); writeFileSync(path, b); return b; } };
}
export const chromium = { launch: async () => ({ newContext: async () => ({ addInitScript: async () => {}, route: async () => {}, newPage: async () => page(), close: async () => {} }), close: async () => {} }) };`;
const pageOf = (t: string) => `export default function Page() { return "${t}"; }\n`;
const ORDER = { steps: [{ say: "Open the shop", open: "/" }, { say: "Go to the cart", click: "Cart" }, { say: "Place the order", click: "Order", see: "Thank you" }] };

function shop(journeys: unknown = { "Order a plant": ORDER }, compare: object = {}, stub = !process.env.CIS_PLAYWRIGHT) {
  const r = join(mkdtempSync(join(tmpdir(), "cis-j-shop-")), "shop");
  const write = (fs: Record<string, string>) => {
    for (const [p, t] of Object.entries(fs)) {
      mkdirSync(dirname(join(r, p)), { recursive: true });
      writeFileSync(join(r, p), t);
    }
  };
  const git = (...a: string[]) => execFileSync("git", ["-C", r, ...a], { encoding: "utf8" });
  const config = (js: unknown, more: object = {}) => write({ "codeistory.shots.json": JSON.stringify({ apps: { web: "http://localhost:1" }, compare: { start: "node cis-shop-server.mjs {port}", ...compare, ...more }, journeys: js }) });
  write({ "package.json": '{"name":"web","dependencies":{"next":"15"},"scripts":{"dev":"next dev","seed":"node seed.js"}}', "app/page.tsx": pageOf("Cart"), "app/cart/page.tsx": pageOf("Order"), "app/thanks/page.tsx": pageOf("Thank you"), "app/about/page.tsx": pageOf("About"), ".gitignore": "node_modules\n.env\n.codeistory\norders.txt\n", "cis-shop-server.mjs": SERVER });
  config(journeys);
  execFileSync("git", ["init", "-q", "-b", "main", r]);
  git("config", "user.name", "Pat");
  git("config", "user.email", "pat@example.com");
  git("add", "-A");
  git("commit", "-qm", "one");
  git("switch", "-qc", "change");
  if (stub) write({ "node_modules/playwright/package.json": '{"name":"playwright","type":"module"}', "node_modules/playwright/index.mjs": BROWSER });
  const using = async <T>(f: (db: ReturnType<typeof connect>) => T | Promise<T>) => {
    await build(r, {});
    const db = connect(r);
    try {
      return await f(db);
    } finally {
      db.close();
    }
  };
  return { r, write, git, config, using, go: (names?: string[]) => using((db) => runJourneys(r, db, { names, wait: 30 })), view: () => using((db) => journeysView(r, db)) };
}

test("demo data: settings that reach outside stop it, by name and never by value", () => {
  const s = shop();
  const { r, write } = s;
  write({
    ".env": 'DATABASE_URL="postgres://sam:hunter2@db.example.com:5432/live"\nREDIS_URL=redis://localhost:6379\nSESSION_SECRET=abc\nSQLITE=file:./dev.db\nNEXT_PUBLIC_SITE=http://localhost:3000\nEMPTY_KEY=\n',
    ".env.local": "MAIL_API_KEY=sk_very_secret # the real one\nSMTP_HOST=mail.example.com\nDEMO_PASSWORD=x\n",
    ".env.example": "OTHER_API_KEY=1\n",
    "app/pay.ts": 'export const k = process.env.PAY_SECRET_KEY + process.env["HOME"];\n',
  });
  s.git("add", "-A");
  const cfg = { compare: { start: "x" }, login: { path: "/in", fields: { Password: "$DEMO_PASSWORD" } } };
  const found = outside(r, cfg, { PAY_SECRET_KEY: "sk_hidden", UNRELATED_API_KEY: "z", HOME: "/home/sam" });
  assert.deepEqual(found.map((o) => [o.name, o.where, o.host]), [["PAY_SECRET_KEY", "the shell", null], ["DATABASE_URL", ".env", "db.example.com"], ["MAIL_API_KEY", ".env.local", null], ["SMTP_HOST", ".env.local", "mail.example.com"]]);
  assert.throws(() => onlyDemo(r, cfg, {}), (e: Error) => /Not started: [^]*DATABASE_URL \(\.env\): db\.example\.com[^]*"allowed"/.test(e.message) && !/hunter2|very_secret|sam/.test(e.message));
  // a demo value, going without, or a person's word; a demo value that points elsewhere isn't one
  const how = (env: Record<string, string>, allowed: string[] = []) => outsideLines(outside(r, { ...cfg, compare: { start: "x", env, allowed } }, {}));
  assert.deepEqual(how({ DATABASE_URL: "file:./demo.db", MAIL_API_KEY: "" }, ["SMTP_HOST"]), []);
  assert.deepEqual(how({ DATABASE_URL: "postgres://staging.example.com/x", MAIL_API_KEY: "demo", SMTP_HOST: "127.0.0.1" }), ["DATABASE_URL (codeistory.shots.json): staging.example.com"]);
});

test("journeys: a step that can't be meant is refused before anything runs", () => {
  const bad = (steps: unknown, more: object = {}) => () => journeysOf({ journeys: { Buy: { steps, ...more } as never } });
  assert.throws(bad([]), /“Buy”: it needs "steps"/);
  assert.throws(bad([{ say: "Open", open: "/" }, { click: "x" }]), /step 2 needs "say"/);
  assert.throws(bad([{ say: "Open", open: "/" }, { say: "Tap", tap: "x" }]), /“Tap” has "tap"\. A step can have "open"/);
  assert.throws(bad([{ say: "Open", open: "/" }, { say: "Wait" }]), /“Wait” does nothing/);
  assert.throws(bad([{ say: "Open", open: "/" }, { say: "Open", click: "x" }]), /two steps say “Open”/);
  assert.throws(bad([{ say: "Go", click: "x" }]), /first step has to "open"/);
  assert.deepEqual(journeysOf(null), []);
});

test("journeys: clicked through twice from the same start, and a person says it's right", async () => {
  const s = shop({ "Order a plant": ORDER, "Lose the way": { steps: [{ say: "Open the shop", open: "/" }, { say: "Find the sale", click: "Sale" }, { say: "Buy it", click: "Order" }] }, "Pick one of two": { steps: [{ say: "Open the shop", open: "/" }, { say: "Pick", click: "Twice" }] } });
  const run = await s.go();
  const of = (n: string) => run.steps.filter((x) => x.journey === n);
  // the second look didn't find the first one's order
  assert.deepEqual(of("Order a plant").map((x) => [x.n, x.route, x.steady, !!x.stopped]), [[1, "/", true, false], [2, "/cart", true, false], [3, "/thanks", true, false]]);
  assert.match(of("Lose the way")[1].stopped!, /nothing here to click says “Sale”/);
  assert.deepEqual(of("Lose the way")[1].offers, ["Cart", "Twice"]);
  assert.equal(of("Lose the way")[2].missed, true);
  assert.match(of("Pick one of two")[1].stopped!, /2 things here say “Twice”/);
  assert.deepEqual(run.unwalked, ["/about"]);
  assert.ok(!existsSync(join(s.r, "orders.txt")), "the real folder isn't touched");
  assert.deepEqual(readdirSync(tmpdir()).filter((f) => /^cis-(walk|journeys)-/.test(f)), [], "no copies left");
  assert.doesNotMatch(execFileSync("ps", ["-axo", "command"], { encoding: "utf8" }), /cis-shop-server\.mjs \d+/);

  const say = (name: string, decision: string, note?: string, id = run.id) => s.using((db) => decideJourney(s.r, db, { name, run: id, decision, note }));
  await assert.rejects(say("Lose the way", "right"), /It stops at “Find the sale”/);
  await assert.rejects(say("Order a plant", "wrong"), /say what's wrong/);
  await assert.rejects(say("Order a plant", "right", undefined, "old"), /reload it/);
  assert.deepEqual([(await say("Order a plant", "wrong", "It should show the price")).state, (await s.view()).journeys[0].asks], ["sent back", ["It should show the price"]]);
  assert.match(JSON.stringify(await s.using((db) => todos(s.r, db))), /Order a plant: It should show the price/);
  const j = await say("Order a plant", "right");
  assert.deepEqual([j.state, j.by, j.asks], ["right", "Pat", []]);
  assert.match(renderJourneys(s.r, await s.view()), /Order a plant {2}right, says Pat[^]*✗ 2\. Find the sale {2}\/\n {6}stops here: [^]*there is: “Cart”, “Twice”[^]*No journey reaches: \/about/);
  // other steps: the answer was about what's gone. Only the one that's asked for is run
  s.config({ "Order a plant": { steps: ORDER.steps.slice(0, 2) }, "Look around": { steps: [{ say: "Open the shop", open: "/" }] } });
  assert.deepEqual((await s.view()).journeys.map((x) => [x.name, x.ran, x.state]), [["Order a plant", false, "open"], ["Look around", false, "open"]]);
  await s.go(["Look around"]);
  assert.deepEqual((await s.view()).journeys.map((x) => [x.name, x.ran]), [["Order a plant", false], ["Look around", true]]);
  await assert.rejects(s.go(["Nope"]), /No journey called “Nope”\. There are: Order a plant, Look around/);
});

test("journeys: nothing starts while a setting reaches outside, and a demo value is what the app gets", async () => {
  const s = shop();
  s.write({ ".env": "MODE_API_KEY=real\nMODE=live\n" });
  await assert.rejects(s.go(), /Not started: [^]*MODE_API_KEY/);
  s.config({ "Order a plant": { steps: [...ORDER.steps.slice(0, 2), { say: "Place the order", click: "Order", see: "on port" }] } }, { env: { MODE_API_KEY: "", MODE: "demo on port {port}" } });
  const run = await s.go();
  assert.deepEqual([run.steps[2].stopped, run.steps[2].steady], [undefined, false], "the port differs, so it isn't steady");
});

test("journeys: none yet says what there is to start from; an app's own UI tests' pictures can be steps", async () => {
  const s = shop(null);
  s.write({ "e2e/buy.spec.ts": 'import { test } from "@playwright/test";\ntest("buys a plant", async ({ page }) => { await page.goto("/"); });\n', "scripts/seed.ts": "export const x = 1;\n", ".env": "PAY_API_KEY=1\n" });
  const v = await s.view();
  assert.deepEqual([v.has!.tests, v.has!.data, v.has!.outside], [[{ path: "e2e/buy.spec.ts", names: ["buys a plant"] }], ["npm run seed", "scripts/seed.ts"], ["PAY_API_KEY (.env)"]]);
  assert.match(renderJourneys(s.r, v), /No journeys yet\.[^]*e2e\/buy\.spec\.ts: buys a plant[^]*PAY_API_KEY/);
  s.config({ "Play a round": { steps: [{ say: "Pick a game", picture: "2-pick" }, { say: "Win", picture: "9-win" }] } });
  mkdirSync(join(s.r, ".codeistory/shots"), { recursive: true });
  writeFileSync(join(s.r, ".codeistory/shots/a.png"), writePng({ width: 9, height: 9, data: Buffer.alloc(324, 9) }));
  saveShots(s.r, [{ app: "web", label: "screen /cart", path: "app/cart/page.tsx", kind: "screen", url: "", at: "2026-01-01", ok: true, status: null, ms: null, source: "tests", gallery: [{ image: "a.png", name: "2-pick.png", at: "2026-01-01" }] }]);
  // one whose name says no screen is kept because a step names it
  s.config({ "Play a round": { steps: [{ say: "Pick a game", picture: "2-pick" }, { say: "Deal", picture: "M~Cards~Dealt" }, { say: "Win", picture: "9-win" }] } });
  const from = mkdtempSync(join(tmpdir(), "cis-j-pics-"));
  for (const n of ["M~Cards~Dealt.png", "other.png"]) writeFileSync(join(from, n), writePng({ width: 9, height: 9, data: Buffer.alloc(324, 50) }));
  await s.using((db) => importShots(s.r, db, [from]));
  const run = await s.go(); // no app is started, so the key doesn't matter
  assert.deepEqual(run.steps.map((x) => [x.say, x.route, !!x.image, !!x.stopped]), [["Pick a game", "/cart", true, false], ["Deal", null, true, false], ["Win", null, false, true]]);
});

test("before-after: a journey that can't be finished any more is said, and a step done another way now isn't", async () => {
  const s = shop();
  s.write({ "app/cart/page.tsx": pageOf("Pay") });
  const res = await beforeAfter(s.r, resolveRange(s.r), { wait: 30 });
  const how = (x: typeof res) => Object.fromEntries(x.screens.filter((c) => c.step).map((c) => [c.step!.say, [c.verdict, !!c.step!.stopped, c.step!.before]]));
  assert.deepEqual(how(res), { "Go to the cart": ["changed", false, "done"], "Place the order": ["couldn't compare", true, "done"], "Open the shop": ["same", false, "done"] });
  assert.match(renderBeforeAfter(res), /Order a plant › Place the order {2}couldn't compare; it stops here now, and didn't before: nothing here to click says “Order”/);
  // the step says so in the same change: each version is clicked its own way
  s.config({ "Order a plant": { steps: [...ORDER.steps.slice(0, 2), { say: "Place the order", click: "Pay", see: "Thank you" }] } });
  assert.deepEqual(how(await beforeAfter(s.r, resolveRange(s.r), { wait: 30 }))["Place the order"], ["same", false, "done"]);
  // a journey that's new here, for something new here
  s.config({ "Read about us": { steps: [{ say: "Open the shop", open: "/" }, { say: "Go to pay", click: "Cart" }, { say: "Pay for it", click: "Pay" }] } });
  const fresh = await beforeAfter(s.r, resolveRange(s.r), { wait: 30 });
  assert.deepEqual(how(fresh)["Pay for it"], ["new", false, "stopped"]);
  assert.match(fresh.notes.join(), /“Order a plant” is a journey this change takes out/);
});

test("before-after from UI tests: the pictures a journey names are its steps", async () => {
  const s = shop({ "Play a round": { steps: [{ say: "Pick a game", picture: "1-pick" }, { say: "Win", picture: "2-win" }] } }, { start: undefined, run: "node snap.mjs", images: "out", once: true });
  const snap = (win: number) => `import { mkdirSync, writeFileSync } from "node:fs"; import { writePng } from ${JSON.stringify(new URL("../src/png.ts", import.meta.url).href)}; mkdirSync("out", { recursive: true });\nfor (const [n, g] of [["1-pick", 20], ["2-win", ${win}], ["3-else", 9]]) writeFileSync("out/" + n + ".png", writePng({ width: 30, height: 30, data: Buffer.alloc(3600, g) }));\n`;
  s.write({ "snap.mjs": snap(60) });
  s.git("add", "-A", "snap.mjs");
  s.git("commit", "-qm", "snap");
  const base = s.git("rev-parse", "HEAD").trim();
  s.write({ "snap.mjs": snap(200) });
  const res = await beforeAfter(s.r, { ...resolveRange(s.r), base });
  assert.deepEqual(res.screens.map((c) => [c.screen, c.verdict, c.step?.say]), [["2-win", "changed", "Win"], ["1-pick", "same", "Pick a game"], ["3-else", "same", undefined]]);
});

/** The shop of the change page, with a journey: what each step looked like before and after. */
async function changed() {
  const s = await change();
  s.edit("pages/remove.tsx", "Sure?", "Really?");
  await s.index();
  const pic = (name: string, grey: number) => {
    const file = join(s.dir, ".codeistory", `${name}.png`);
    writeFileSync(file, writePng({ width: 20, height: 20, data: Buffer.alloc(1600, grey) }));
    return file;
  };
  const step = (n: number, say: string, route: string, file: string | null, words: string[], more = {}) => ({ screen: stepName("Remove an item", say), file, words, step: { journey: "Remove an item", n, say, route, ...more } });
  const screen = (at: string, file: string, words: string[]) => ({ screen: at, file, words, status: 200 });
  const [a, b, c, d, e] = [pic("a", 10), pic("b", 90), pic("c", 150), pic("d", 200), pic("e", 240)];
  const before = [screen("/remove", a, ["Sure?"]), step(1, "Open it", "/remove", a, ["Sure?"]), step(2, "Say yes", "/remove", c, ["Gone"]), step(3, "Go back", "/items", c, ["Items"])];
  const after = (stops: boolean) => [screen("/remove", b, ["Really?"]), step(1, "Open it", "/remove", b, ["Really?"]), step(2, "Say yes", "/remove", d, ["Gone for good"]), stops ? step(3, "Go back", "/items", e, [], { stopped: "nothing here to click says “Back”" }) : step(3, "Go back", "/items", c, ["Items"])];
  const shootAll = (stops: boolean) => report(s.dir, resolveRange(s.dir), [before, after(stops)], { start: "npm start" }, [], Date.now(), { app: "shop" });
  return { ...s, shootAll };
}

test("change: a difference is answered once, wherever it shows, and a broken journey comes first", async () => {
  const s = await changed();
  s.shootAll(true);
  const v = await s.view();
  // the first step looks as the screen does: only what shows after the click is asked about on its own
  assert.deepEqual(v.screens.items.map((i) => [i.screen, i.route]), [["/remove", "/remove"], ["Remove an item › Say yes", "/remove"]]);
  assert.deepEqual(v.screens.journeys[0].steps.map((x) => [x.how, x.under]), [["changed", "/remove"], ["changed", null], ["stops", null]]);
  assert.deepEqual(v.screens.journeys[0].stops, { say: "Go back", why: "nothing here to click says “Back”", now: true });
  assert.deepEqual([v.screens.unread, v.screens.same], [[], []]);
  assert.match(renderChange(v), /Journeys that can't be finished\n {2}✗ Remove an item stops at “Go back”, and didn't before/);
  await s.decide("Remove an item › Say yes", "agreed");
  assert.equal((await s.view()).screens.items.find((i) => i.screen.endsWith("Say yes"))!.state, "agreed");
  s.shootAll(false);
  assert.equal((await s.view()).screens.journeys[0].stops, null);
});

test("page: a broken journey, its steps before and after, and saying a journey is right", { skip: noBrowser() }, async () => {
  const s = await changed();
  s.shootAll(true);
  const p = await open(s.dir, "#change");
  try {
    await p.wait("the journey", '!!document.querySelector(".chg[data-journey]")');
    const says = await p.text(".chg[data-journey]");
    assert.match(says, /Can't be finished now[^]*It stops at “Go back”, and didn't before[^]*The same difference as \/remove: answered there[^]*Answered below/);
    assert.match(await p.text("h2.grp"), /A journey can't be finished now/);
    assert.match(await p.text(".settle"), /Not finished yet, for whoever builds it[^]*A journey people could finish before can't be finished now: “Remove an item”/);
    assert.match(says, /Gone for good/, "the words that differ, beside the pictures");
  } finally {
    await p.close();
  }
  const t = shop({ "Order a plant": ORDER }, {}, true);
  await t.go();
  const q = await open(t.r, "#journeys");
  try {
    await q.wait("the steps", 'document.querySelectorAll(".jstep img").length === 3');
    assert.match(await q.text(".jrow"), /Order a plant[^]*Is this right\?[^]*Open the shop[^]*Place the order/);
    await q.click(".jrow .answer button.primary", "Agree");
    await q.wait("the answer", '/Right, says Pat|Agreed/.test(document.querySelector(".jrow").innerText)');
    assert.equal((await t.view()).journeys[0].state, "right");
  } finally {
    await q.close();
  }
});

test("copies: packages are cloned in one go on a Mac, without their cache, and links are kept", () => {
  const { r, write } = shop();
  write({ "node_modules/a/index.js": "1", "node_modules/.cache/x": "old", "packages/b/node_modules/c/index.js": "2" });
  const to = join(mkdtempSync(join(tmpdir(), "cis-j-copy-")), "shop");
  copyRepo(r, to);
  assert.equal(readFileSync(join(to, "node_modules/a/index.js"), "utf8"), "1");
  assert.equal(readFileSync(join(to, "packages/b/node_modules/c/index.js"), "utf8"), "2");
  assert.ok(!existsSync(join(to, "node_modules/.cache")));
  writeFileSync(join(to, "node_modules/a/index.js"), "changed");
  assert.equal(readFileSync(join(r, "node_modules/a/index.js"), "utf8"), "1", "its own copy");
  assert.equal(cloneFolder(join(r, "node_modules"), to), false, "never over something that's there");
});
