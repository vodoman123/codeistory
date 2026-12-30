/** A small shop to click through, for the tests of journeys. */

import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../../src/indexer.ts";
import { journeysView, runJourneys } from "../../src/journeyrun.ts";
import { writePng } from "../../src/png.ts";
import { connect } from "../../src/store.ts";
import { open } from "./browser.ts";
import { change } from "./screens.ts";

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
import { writePng } from ${JSON.stringify(new URL("../../src/png.ts", import.meta.url).href)};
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
export const pageOf = (t: string) => `export default function Page() { return "${t}"; }\n`;
export const ORDER = { steps: [{ say: "Open the shop", open: "/" }, { say: "Go to the cart", click: "Cart" }, { say: "Place the order", click: "Order", see: "Thank you" }] };

export function shop(journeys: unknown = { "Order a plant": ORDER }, compare: object = {}, stub = !process.env.CIS_PLAYWRIGHT) {
  const r = join(mkdtempSync(join(tmpdir(), "cis-j-shop-")), "shop");
  const write = (fs: Record<string, string>) => {
    for (const [p, t] of Object.entries(fs)) {
      mkdirSync(dirname(join(r, p)), { recursive: true });
      writeFileSync(join(r, p), t);
    }
  };
  const git = (...a: string[]) => execFileSync("git", ["-C", r, ...a], { encoding: "utf8" });
  const config = (js: unknown, more: object = {}) => write({ "codeistory.shots.json": JSON.stringify({ apps: { web: "http://localhost:1" }, compare: { start: `node cis-shop-server.mjs {port} ${process.pid}`, ...compare, ...more }, journeys: js }) });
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
