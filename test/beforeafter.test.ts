/** Before and after pictures (src/beforeafter.ts, src/png.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { beforeAfter, dataFiles, saysNow, renderBeforeAfter } from "../src/beforeafter.ts";
import { resolveRange } from "../src/card.ts";
import { initParsers } from "../src/parse.ts";
import { difference, readPng, sideBySide, writePng, type Picture } from "../src/png.ts";

await initParsers();
process.env.TMPDIR = mkdtempSync(join(tmpdir(), "cis-ba-")); // copies left behind are looked for: only this file's

const blank = (width: number, height: number, c = 255): Picture => ({ width, height, data: Buffer.alloc(width * height * 4, Buffer.from([c, c, c, 255])) });
const paint = (p: Picture, x: number, y: number, w: number, h: number, c: number) => {
  const out = { ...p, data: Buffer.from(p.data) };
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) out.data.fill(c, (j * p.width + i) * 4, (j * p.width + i) * 4 + 3);
  return out;
};

function repo(files: Record<string, string>) {
  const r = mkdtempSync(join(tmpdir(), "cis-ba-test-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  const write = (fs: Record<string, string>) => {
    for (const [p, t] of Object.entries(fs)) {
      mkdirSync(dirname(join(r, p)), { recursive: true });
      writeFileSync(join(r, p), t);
    }
  };
  const git = (...a: string[]) => execFileSync("git", ["-C", r, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" });
  write(files);
  git("add", "-A");
  git("commit", "-qm", "one");
  git("switch", "-qc", "change");
  return { r, write, git };
}

test("png: what's written reads back, every filter and color type a browser or simulator uses", () => {
  let p = blank(70, 40);
  for (let i = 0; i < p.data.length; i++) if (i % 4 !== 3) p.data[i] = (i * 7 + (i >> 5)) & 255;
  assert.deepEqual(readPng(writePng(p)), p);
  // one row per filter, RGB, made by hand from 3x5 of a known picture
  const px = Buffer.from(Array.from({ length: 45 }, (_, i) => (i * 37 + 11) & 255));
  const at = (y: number, i: number) => (y < 0 || i < 0 ? 0 : px[y * 9 + i]);
  const rows = [0, 1, 2, 3, 4].map((f) => {
    const row = Buffer.alloc(10);
    row[0] = f;
    for (let i = 0; i < 9; i++) {
      const [l, u, c] = [at(f, i - 3), at(f - 1, i), i < 3 ? 0 : at(f - 1, i - 3)];
      const q = l + u - c;
      const paeth = Math.abs(q - l) <= Math.abs(q - u) && Math.abs(q - l) <= Math.abs(q - c) ? l : Math.abs(q - u) <= Math.abs(q - c) ? u : c;
      row[i + 1] = at(f, i) - [0, l, u, (l + u) >> 1, paeth][f];
    }
    return row;
  });
  const chunk = (n: string, b: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, b.length]), Buffer.from(n), b, Buffer.alloc(4)]);
  const head = Buffer.from([0, 0, 0, 3, 0, 0, 0, 5, 8, 2, 0, 0, 0]);
  const file = Buffer.concat([writePng(p).subarray(0, 8), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
  const got = readPng(file)!;
  assert.deepEqual([...got.data].filter((_, i) => i % 4 !== 3), [...px]);
  assert.equal(readPng(Buffer.from("not a picture")), null);
  assert.equal(readPng(file.subarray(0, 50)), null, "cut short");
});

test("difference: a box around what changed; what moves by itself, and the rest of its line, isn't counted", () => {
  const a = blank(400, 300);
  const b = paint(a, 50, 200, 20, 10, 0);
  assert.deepEqual(difference(a, b).box, { x: 50, y: 200, width: 20, height: 10 });
  assert.equal(difference(a, a).pixels, 0);
  assert.equal(difference(a, blank(400, 320)).box!.y, 300, "a page that got longer");
  assert.deepEqual(difference(a, paint(blank(400, 900), 100, 350, 200, 40, 0)).box, { x: 100, y: 350, width: 200, height: 40 }, "longer: around what's there, not its margins");
  // a clock at the top: its seconds differ between takes, its minutes only from the older picture
  const now = paint(paint(b, 60, 20, 8, 10, 0), 100, 20, 8, 10, 0);
  const later = paint(paint(b, 60, 20, 8, 10, 0), 100, 20, 8, 10, 90);
  assert.deepEqual(difference(a, now, { moving: later }).box, { x: 50, y: 200, width: 20, height: 10 });
  assert.equal(difference(a, paint(a, 0, 0, 400, 20, 0), { ignoreTop: 20 }).pixels, 0);
});

test("side by side: both pictures, marked; a long page shows the part around the change", () => {
  const a = blank(400, 5000);
  const b = paint(a, 50, 4000, 20, 10, 0);
  const s = sideBySide(a, b, difference(a, b).box);
  assert.ok(s.width > 800 && s.height < 1200, `${s.width}x${s.height}`);
  const red = [...Array(s.width * s.height).keys()].filter((i) => s.data[i * 4] === 229 && s.data[i * 4 + 1] === 72).length;
  assert.ok(red > 100);
  assert.ok(sideBySide(null, b, null).width > 800);
});

// a "UI test" that draws the screens a file describes
const DRAW = `import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { writePng } from ${JSON.stringify(new URL("../src/png.ts", import.meta.url).href)};
mkdirSync("out/deep", { recursive: true });
for (const [name, dark] of Object.entries(JSON.parse(readFileSync("screens.json", "utf8")))) {
  const data = Buffer.alloc(60 * 60 * 4, 255);
  for (let i = 0; i < dark * 4; i++) if (i % 4 !== 3) data[i] = 0;
  writeFileSync("out/" + name + ".png", writePng({ width: 60, height: 60, data }));
}
`;
const copies = () => readdirSync(tmpdir()).filter((f) => f.startsWith("cis-before-after-"));
const RUN = `${JSON.stringify(process.execPath)} --disable-warning=ExperimentalWarning draw.mjs`;

test("before-after from UI tests: changed, new, removed and same; the repo isn't touched", async () => {
  const { r, write, git } = repo({ "draw.mjs": DRAW, "screens.json": '{"Shop":10,"Home":100,"deep/Old":5}', "codeistory.shots.json": JSON.stringify({ compare: { run: RUN, images: "out" } }), ".gitignore": "out\n.codeistory\n" });
  write({ "screens.json": '{"Shop":900,"Home":100,"New":5}', "draw.mjs": DRAW.replace("dark * 4;", "(name === 'Home' ? 100 + again : dark) * 4;").replace("mkdirSync(", "let again = 30;\ntry { again = readFileSync('ran').length * 90; } catch {}\nwriteFileSync('ran', 'x');\nmkdirSync("), "out/Stale.png": "left from an earlier run" });
  const was = git("status", "--porcelain");
  const others = copies(); // another run on this machine
  const res = await beforeAfter(r, resolveRange(r));
  assert.deepEqual(res.screens.map((s) => [s.screen, s.verdict]), [["Shop", "changed"], ["New", "new"], ["deep/Old", "removed"], ["Home", "same"]]);
  assert.equal(git("status", "--porcelain"), was);
  assert.ok(!existsSync(join(r, "out/Shop.png")), "its tests ran in the copies");
  const shop = readPng(readFileSync(res.screens[0].picture!))!;
  assert.ok(shop.width > 120);
  assert.match(renderBeforeAfter(res), /Shop {2}24\.7% of it changed\n {4}.*shop\.png[^]*1 other looks the same\.\nPart of Home looks different each time it's opened, so that part wasn't compared:/);
  const html = readFileSync(res.page, "utf8");
  assert.match(html, /data:image\/png;base64/);
  assert.match(html, /Looks the same<\/h2><p>Home</);
  // a range, with nothing in the working tree
  git("add", "-A");
  git("commit", "-qm", "two");
  assert.equal((await beforeAfter(r, resolveRange(r, "main..change"))).screens[0].verdict, "changed");
  assert.deepEqual(copies().filter((f) => !others.includes(f)), []);
});

test("before-after: says what's missing or wrong", async () => {
  const { r, write } = repo({ "a.txt": "a" });
  const go = () => beforeAfter(r, resolveRange(r), { wait: 3 });
  await assert.rejects(go, /No codeistory\.shots\.json[^]*"start"/);
  write({ "codeistory.shots.json": '{"compare":{"run":"true"}}' });
  await assert.rejects(go, /not "images"/);
  write({ "codeistory.shots.json": '{"compare":{"run":"echo nothing here","images":"out"}}' });
  await assert.rejects(go, /saved no pictures in out for the version before:[^]*nothing here/);
  write({ "codeistory.shots.json": '{"compare":{"run":"true","images":"../out"}}' });
  await assert.rejects(go, /inside the repo/);
});

test("before-after for a web app: starts each version, opens its screens, and leaves nothing running", async () => {
  const pageOf = (t: string) => `export default function Page() { return "${t}"; }\n`;
  const { r, write } = repo({
    "package.json": '{"name":"web","dependencies":{"next":"15"}}',
    "app/page.tsx": pageOf("home"),
    "app/pricing/page.tsx": pageOf("ten"),
    ".gitignore": "node_modules\n.env\n.codeistory\n",
    "cis-test-server.mjs": `import http from "node:http"; import fs from "node:fs";
if (!fs.readFileSync(".env", "utf8")) process.exit(1);
http.createServer((q, s) => { const f = "app" + (q.url === "/" ? "" : q.url) + "/page.tsx"; s.end(fs.existsSync(f) ? /"(.*)"/.exec(fs.readFileSync(f, "utf8"))[1] : "?"); }).listen(process.argv[2]);`,
    "codeistory.shots.json": JSON.stringify({ apps: { web: "http://localhost:1" }, compare: { start: "node cis-test-server.mjs {port}" } }),
  });
  // stands in for a browser: a picture whose color comes from the page's text
  write({
    ".env": "A=1",
    "node_modules/playwright/package.json": '{"name":"playwright","type":"module"}',
    "node_modules/playwright/index.mjs": `import { writeFileSync } from "node:fs";
import { writePng } from ${JSON.stringify(new URL("../src/png.ts", import.meta.url).href)};
const page = () => { let text = "", at = ""; return { on() {}, async goto(u) { at = u; text = await (await fetch(u)).text(); return { status: () => 200 }; }, async waitForLoadState() {}, async evaluate() {}, url: () => at, title: async () => text,
  async screenshot({ path }) { writeFileSync(path, writePng({ width: 40, height: 40, data: Buffer.alloc(6400, text.length * 20) })); } }; };
export const chromium = { launch: async () => ({ newContext: async () => ({ newPage: async () => page(), close: async () => {} }), close: async () => {} }) };`,
    "app/pricing/page.tsx": pageOf("eleven"),
    "app/faq/page.tsx": pageOf("faq"),
  });
  const res = await beforeAfter(r, resolveRange(r), { wait: 30 });
  assert.deepEqual(res.screens.map((s) => [s.screen, s.verdict]), [["/pricing", "changed"], ["/faq", "new"], ["/", "same"]]);
  // the version before doesn't change: its pictures are used again, until something that goes into them does
  const again = async (o = {}) => (await beforeAfter(r, resolveRange(r), { wait: 30, ...o }));
  const kept = await again();
  assert.deepEqual(kept.screens.map((s) => [s.screen, s.verdict]), res.screens.map((s) => [s.screen, s.verdict]));
  assert.match(kept.notes.join(), /version before are from just now/);
  assert.deepEqual((await again({ fresh: true })).notes, []);
  write({ ".env": "A=2" });
  assert.deepEqual((await again()).notes, []);
  // a page that moved before the change too is left out, and named; one that only moves now is shown
  const server = readFileSync(join(r, "cis-test-server.mjs"), "utf8");
  const moving = (from: string, to: string) => {
    execFileSync("git", ["-C", r, "switch", "-q", "main"]);
    write({ "cis-test-server.mjs": `let n = 0; ${server.replace('(q, s) => {', '(q, s) => { if (q.url === "/pricing") n++;')}`, "app/pricing/page.tsx": pageOf(from) });
    write({ "cis-test-server.mjs": readFileSync(join(r, "cis-test-server.mjs"), "utf8").replace('[1] : "?"', '[1].replace("*", () => "x".repeat(n)) : "?"') });
    execFileSync("git", ["-C", r, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qam", "moves"]);
    write({ "app/pricing/page.tsx": pageOf(to) });
    return beforeAfter(r, { ...resolveRange(r), base: execFileSync("git", ["-C", r, "rev-parse", "HEAD"], { encoding: "utf8" }).trim() }, { wait: 30, screens: ["/pricing"] });
  };
  const both = await moving("a*", "ab*");
  assert.deepEqual(both.screens.map((s) => [s.screen, s.verdict, s.moves]), [["/pricing", "same", true]]);
  assert.match(renderBeforeAfter(both), /Part of \/pricing looks different each time it's opened, so that part wasn't compared:/);
  // "abc" is what the new version shows the first time: a match by chance
  for (const from of ["abcdef", "abc"]) {
    const now = await moving(from, "ab*");
    assert.deepEqual(now.screens.map((s) => [s.screen, s.verdict]), [["/pricing", "changed"]], from);
    assert.match(renderBeforeAfter(now), /looked different the second time it was opened, and the old one didn't/);
    assert.notDeepEqual(readFileSync(now.screens[0].before!), readFileSync(now.screens[0].after!));
  }
  assert.doesNotMatch(execFileSync("ps", ["-axo", "command"], { encoding: "utf8" }), /cis-test-server\.mjs \d+/);
  write({ "codeistory.shots.json": JSON.stringify({ apps: { web: "http://localhost:1" }, compare: { start: "echo broken; exit 3" } }) });
  await assert.rejects(beforeAfter(r, resolveRange(r), { wait: 5 }), /stopped before it answered:[^]*broken/);
});

test("before-after: demo data that changed is told apart from the app's own changes", async () => {
  const pageOf = (t: string) => `export default function Page() { return "${t}"; }\n`;
  const start = "npm run -s seed && node cis-test-server.mjs {port}";
  const { r, write } = repo({
    "package.json": '{"name":"web","dependencies":{"next":"15"},"scripts":{"seed":"node scripts/seed.mjs --fresh"}}',
    "app/page.tsx": pageOf("desk "),
    "app/pricing/page.tsx": pageOf("price "),
    "app/about/page.tsx": pageOf("about"),
    "scripts/seed.mjs": 'import fs from "node:fs"; fs.writeFileSync("data.txt", "4 h");\n',
    ".gitignore": "node_modules\n.codeistory\ndata.txt\n",
    "cis-test-server.mjs": `import http from "node:http"; import fs from "node:fs";
http.createServer((q, s) => { const f = "app" + (q.url === "/" ? "" : q.url) + "/page.tsx"; const t = /"(.*)"/.exec(fs.readFileSync(f, "utf8"))[1]; s.end(t.endsWith(" ") ? t + fs.readFileSync("data.txt", "utf8") : t); }).listen(process.argv[2]);`,
    "codeistory.shots.json": JSON.stringify({ apps: { web: "http://localhost:1" }, compare: { start } }),
  });
  assert.deepEqual(dataFiles(r, { start }), ["scripts/seed.mjs"]);
  assert.deepEqual(dataFiles(r, { start: "node scripts/seed.mjs" }), [], "what runs last is the app");
  assert.deepEqual(dataFiles(r, { start, data: [] }), []);
  write({
    "node_modules/playwright/package.json": '{"name":"playwright","type":"module"}',
    "node_modules/playwright/index.mjs": `import { writeFileSync } from "node:fs";
import { writePng } from ${JSON.stringify(new URL("../src/png.ts", import.meta.url).href)};
const page = () => { let text = "", at = ""; return { on() {}, async goto(u) { at = u; text = await (await fetch(u)).text(); return { status: () => 200 }; }, async waitForLoadState() {}, async evaluate() {}, url: () => at, title: async () => text,
  async screenshot({ path }) { writeFileSync(path, writePng({ width: 40, height: 40, data: Buffer.from(Array.from({ length: 6400 }, (_, i) => (i % 4 === 3 ? 255 : (text.length * 20) % 256))) })); } }; };
export const chromium = { launch: async () => ({ newContext: async () => ({ newPage: async () => page(), close: async () => {} }), close: async () => {} }) };`,
    "scripts/seed.mjs": 'import fs from "node:fs"; fs.writeFileSync("data.txt", "14 h");\n',
    "app/pricing/page.tsx": pageOf("new price "),
  });
  const res = await beforeAfter(r, resolveRange(r), { wait: 30 });
  assert.deepEqual(res.screens.map((s) => [s.screen, s.verdict, s.held?.same]).sort(), [["/", "changed", true], ["/about", "same", undefined], ["/pricing", "changed", false]]);
  assert.match(res.notes.join(), /demo data changed too \(scripts\/seed\.mjs\): the new version was also run/);
  assert.match(renderBeforeAfter(res), /Looks as it did before when the demo data is as it was/);
  assert.match(readFileSync(join(r, "scripts/seed.mjs"), "utf8"), /14 h/, "the repo isn't touched");
  // and in a git worktree, whose .git is a file that isn't copied
  const tree = `${r}-tree`;
  execFileSync("git", ["-C", r, "worktree", "add", "-q", "-b", "tree", tree]);
  for (const f of ["node_modules", "scripts/seed.mjs", "app/pricing/page.tsx"]) cpSync(join(r, f), join(tree, f), { recursive: true });
  const there = await beforeAfter(tree, resolveRange(tree), { wait: 30 });
  assert.deepEqual(there.screens.map((s) => [s.screen, s.held?.same]).sort(), [["/", true], ["/about", undefined], ["/pricing", false]], there.notes.join());
  // the old data doesn't work with the new version: said, and nothing is claimed
  write({ "cis-test-server.mjs": readFileSync(join(r, "cis-test-server.mjs"), "utf8") + '\nif (fs.readFileSync("data.txt", "utf8") === "4 h") process.exit(1);\n' });
  const no = await beforeAfter(r, resolveRange(r), { wait: 30 });
  assert.match(no.notes.join(), /couldn't be run with it as it was/);
  assert.ok(no.screens.every((s) => !s.held));
});

test("what a screen says: the new demo data's lines are apart", () => {
  const s = { gone: ["8 h", "Backups"], came: ["Change the plan", "$120 an hour"], held: { same: false, gone: ["8 h"], came: ["Change the plan", "4 h"] } };
  assert.deepEqual(saysNow(s), ["No longer says “8 h”", "Now says “Change the plan”", "Now says, with the new demo data: “$120 an hour”"]);
});
