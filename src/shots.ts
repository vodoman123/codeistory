/**
 * Screenshots of entry points (#60): what each screen looks like and what each API route answers, so the page
 * shows the product next to its code.
 *
 *   screens   a browser (Playwright, the repo's own install or CIS_PLAYWRIGHT) opens each screen's URL, logged in
 *             when the config says how, and saves a screenshot with the page title, the HTTP status, where it
 *             ended up (a redirect to /login says the screen needs a session) and any console errors. The same
 *             steps are written as a Playwright spec (.codeistory/shots/screens.spec.ts) to copy into your tests.
 *   API       each GET route is called and its response kept: status, time, and the body with secrets redacted.
 *             Path parameters come from the config or from earlier responses (/items/{id} takes an id from
 *             /items/). Other methods change data, so they're only called when the config lists them with a body.
 *
 * Config, codeistory.shots.json at the repo root (no secrets in it: "$NAME" reads an environment variable):
 *   {
 *     "apps": { "frontend": "http://localhost:5173", "backend": "http://localhost:8000" },
 *     "login": { "app": "frontend", "path": "/login", "fields": { "Email": "$ADMIN_EMAIL", "Password": "$ADMIN_PASSWORD" }, "submit": "Log in" },
 *     "api": { "auth": { "request": "POST /api/v1/login/access-token", "form": { "username": "$ADMIN_EMAIL", "password": "$ADMIN_PASSWORD" }, "token": "access_token" },
 *              "headers": { "x-api-key": "$API_KEY" } },
 *     "params": { "id": "1" },
 *     "requests": { "POST /api/v1/items/": { "json": { "title": "Example" } } },
 *     "skip": ["screen /reset-password"],
 *     "screens": { "/orders/[id]": { "size": "phone", "states": { "refused": { "id": "7" } } } }
 *   }
 * Only local hosts are contacted unless --allow-remote: this sends requests with your credentials.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as gitlog from "./gitlog.ts";
import type { DB } from "./store.ts";
import { devServer } from "./stack.ts";
import { UserError } from "./store.ts";
import type { Journey } from "./journeys.ts";

export const CONFIG_FILE = "codeistory.shots.json";
export const SHOTS_DIR = join(".codeistory", "shots");

export interface ShotsConfig {
  apps?: Record<string, string>;
  login?: { app?: string; path: string; fields: Record<string, string>; submit?: string; waitFor?: string };
  api?: { auth?: { request: string; form?: Record<string, string>; json?: Record<string, unknown>; token: string; header?: string; scheme?: string }; headers?: Record<string, string> };
  params?: Record<string, string>;
  requests?: Record<string, { json?: unknown; form?: Record<string, string>; headers?: Record<string, string> }>;
  skip?: string[];
  /** What people call a screen, how it's looked at: a size ("phone", or "820x1180"), and other states of it, each a set of params that shows it ("?name" adds to the address). */
  screens?: Record<string, { name?: string; size?: string; states?: Record<string, Record<string, string>> }>;
  /** UI-test screenshots to screens, for names that don't say which screen: { "android-*-room*": "Room" } (glob → screen) */
  map?: Record<string, string>;
  /** How `cis before-after` gets its pictures (src/beforeafter.ts) */
  compare?: { start?: string; app?: string; cwd?: string; install?: string; run?: string; images?: string; once?: boolean; ignoreTop?: number; data?: string[]; env?: Record<string, string>; today?: string; allowed?: string[] };
  /** What people do from start to finish, clicked through with a picture after each step (src/journeys.ts) */
  journeys?: Record<string, Journey>;
}

export interface Shot {
  app: string;
  label: string; // the entry's label, how the page finds it
  path: string; // the entry's file
  kind: "screen" | "api";
  url: string; // what was requested
  at: string; // ISO time
  ok: boolean;
  status: number | null;
  ms: number | null;
  image?: string; // file name in .codeistory/shots
  title?: string;
  words?: string[]; // what the screen says, line by line (before and after only)
  finalUrl?: string; // where the browser ended up
  console?: string[]; // console errors on the screen
  contentType?: string;
  body?: string; // the response, redacted and trimmed
  note?: string; // why it wasn't taken, or what's odd
  source?: "browser" | "tests"; // taken by cis shots, or imported from UI-test screenshots (cis shots --from)
  gallery?: { image: string; name: string; at: string; test?: string }[]; // UI-test screenshots of this screen, newest first
  commit?: string; // the commit the app was running from (#69); "-dirty" when the working tree had changes
  state?: string; // which of its states this is ("screens" in the config); none: the usual one
  signedIn?: boolean; // taken with a session (the screen sends visitors to sign in)
}

interface Target {
  app: string;
  kind: "screen" | "api";
  label: string;
  path: string;
  method: string;
  route: string; // path with parameters (/items/{id}, /users/:id)
  base: string;
  size: { width: number; height: number };
  state?: string;
  params?: Record<string, string>; // what shows that state
}

/** "phone", "820x1180", or nothing: a laptop's window. */
export function sizeOf(size: string | undefined, screen: string): { width: number; height: number } {
  if (!size) return { width: 1280, height: 800 };
  if (size === "phone") return { width: 390, height: 844 };
  const m = /^(\d{2,4})x(\d{2,4})$/.exec(size);
  if (!m) throw new UserError(`${CONFIG_FILE}: the size of ${screen} is "phone" or a width and height such as "820x1180", not "${size}"`);
  return { width: Number(m[1]), height: Number(m[2]) };
}
/** A screen in one of its states is named after both: "/orders/[id] · refused". */
export const STATE = " · ";
export const shotName = (s: { label: string; state?: string }) => s.label.replace(/^screen /, "") + (s.state ? STATE + s.state : "");

/** "$NAME" → the environment variable; anything else as written. */
export function envValue(v: string, e: Record<string, string | undefined>): string {
  return v.replace(/^\$(\w+)$/, (_, n: string) => {
    if (e[n] === undefined) throw new UserError(`${CONFIG_FILE} uses $${n}, which isn't set in the environment`);
    return e[n]!;
  });
}
/**
 * What the config takes from the environment that isn't there, so it's said before minutes of work. Where a file in the
 * repo sets it, that file is named; the value is never read out.
 */
export function missingEnv(repo: string, cfg: ShotsConfig, e: Record<string, string | undefined> = process.env): string | null {
  const names = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      const n = /^\$(\w+)$/.exec(v)?.[1];
      if (n && e[n] === undefined) names.add(n);
    } else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (k !== "api" && k !== "compare") walk(x);
  };
  walk(cfg);
  if (!names.size) return null;
  const sets = [".env.local", ".env", ".env.development"].find((f) => {
    const p = join(repo, f);
    return existsSync(p) && [...names].some((n) => new RegExp(`^\\s*(?:export\\s+)?${n}=`, "m").test(readFileSync(p, "utf8")));
  });
  return `${CONFIG_FILE} uses ${[...names].map((n) => `$${n}`).join(", ")}, which ${names.size === 1 ? "isn't" : "aren't"} set in the environment.${sets ? ` ${sets} has ${names.size === 1 ? "it" : "some"}: load that file in the same shell first (\`set -a; . ./${sets}; set +a\`).` : ""}`;
}
const envAll = <T extends Record<string, string>>(o: T | undefined, e: Record<string, string | undefined>) =>
  Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, envValue(v, e)]));

const SECRET_KEY = /token|password|passwd|secret|api[_-]?key|authorization|cookie|session|credential|private/i;
/** Secrets out of a JSON response before it's kept: values under secret-looking keys, and bearer tokens. */
export function redact(body: string): string {
  try {
    const walk = (x: unknown): unknown =>
      Array.isArray(x) ? x.map(walk) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, SECRET_KEY.test(k) && v !== null && typeof v !== "object" ? "[redacted]" : walk(v)])) : x;
    return JSON.stringify(walk(JSON.parse(body)), null, 2);
  } catch {
    return body.replace(/(bearer\s+)[\w.~+/=-]{12,}/gi, "$1[redacted]").replace(/eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g, "[redacted]");
  }
}

export const isLocal = (u: string) => {
  try {
    const h = new URL(u).hostname;
    return /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|::1|.*\.localhost|host\.docker\.internal)$/.test(h) || /^(10|192\.168)\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
  } catch {
    return false;
  }
};
// A GET that ends a session or removes something isn't safe to call just to look at it.
const UNSAFE = /log-?out|sign-?out|delete|remove|destroy|unsubscribe|revoke/i;

export function slug(app: string, label: string): string {
  const base = `${app}-${label}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
  return `${base}-${createHash("sha1").update(`${app}\t${label}`).digest("hex").slice(0, 6)}`;
}

export function loadConfig(repo: string): ShotsConfig | null {
  const p = join(repo, CONFIG_FILE);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch (e) {
    throw new UserError(`${CONFIG_FILE} isn't valid JSON: ${(e as Error).message}`);
  }
}

/** A starting config: each app with screens or API routes, and a guess at its local address. */
export function starterConfig(repo: string, db: DB): ShotsConfig {
  const apps = db.prepare("SELECT app, SUM(kind = 'screen') AS screens, SUM(kind = 'route') AS routes FROM entries GROUP BY app HAVING screens > 0 OR routes > 0").all() as { app: string; screens: number; routes: number }[];
  const out: ShotsConfig = { apps: {} };
  let port = 3000;
  for (const a of apps) {
    const dir = (db.prepare("SELECT dir FROM apps WHERE name = ?").get(a.app) as { dir: string } | undefined)?.dir ?? "";
    let pkg = "";
    try {
      pkg = readFileSync(join(repo, dir, "package.json"), "utf8");
    } catch {}
    // the framework's default or the port its scripts set (Expo 8081, Vite 5173, Next 3000, Django 8000…)
    const known = devServer(repo, dir);
    const guess = known ? known.url : `http://localhost:${/\bvite\b/.test(pkg) ? 5173 : a.screens === 0 && !pkg ? 8000 : port++}`;
    out.apps![a.app] = guess;
  }
  out.skip = [];
  return out;
}

/** Fill {id} / :id / [id] from config params, then from values earlier responses carried. */
function fill(route: string, params: Record<string, string>, seen: Map<string, string>): string | null {
  let missing = false;
  const out = route.replace(/\{(\w+)(?::[^}]*)?\}|:(\w+)\??|\[(?:\.\.\.)?(\w+)\]/g, (_, a: string, b: string, c: string) => {
    const name = a ?? b ?? c;
    const v = params[name] ?? seen.get(`${route.split(/[{:[]/)[0]}|${name}`) ?? seen.get(`${route.split(/[{:[]/)[0]}|id`);
    if (v === undefined) {
      if (b && _.endsWith("?")) return "";
      missing = true;
      return _;
    }
    return encodeURIComponent(v);
  });
  const query = Object.entries(params).filter(([k]) => k.startsWith("?")).map(([k, v]) => `${encodeURIComponent(k.slice(1))}=${encodeURIComponent(v)}`);
  return missing ? null : out.replace(/\/{2,}/g, "/") + (query.length ? `?${query.join("&")}` : "");
}

/** Values a list response offers for the routes under it: GET /items/ → [{id: 3}] gives /items/{id} id=3. */
function remember(route: string, body: unknown, seen: Map<string, string>) {
  const list = Array.isArray(body) ? body : body && typeof body === "object" ? Object.values(body as object).find(Array.isArray) : null;
  const first = Array.isArray(list) ? list.find((x) => x && typeof x === "object") : null;
  if (!first) return;
  const base = route.replace(/\/?$/, "/");
  for (const [k, v] of Object.entries(first)) if (typeof v === "string" || typeof v === "number") seen.set(`${base}|${k}`, String(v));
}

function targets(db: DB, cfg: ShotsConfig, only?: "screens" | "api", app?: string): Target[] {
  const rows = db.prepare("SELECT app, kind, label, path, url FROM entries WHERE kind IN ('screen', 'route')" + (app ? " AND app = ?" : "")).all(...(app ? [app] : [])) as { app: string; kind: string; label: string; path: string; url: string | null }[];
  const out: Target[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const base = cfg.apps?.[r.app];
    if (!base || cfg.skip?.includes(r.label) || cfg.skip?.includes(r.url ?? "")) continue;
    const [verb, ...rest] = (r.url ?? r.label).split(" ");
    const route = rest.join(" ");
    if (!route.startsWith("/") || route.includes("*")) continue;
    const kind = r.kind === "screen" ? "screen" : "api";
    if (only && (only === "screens") !== (kind === "screen")) continue;
    if (kind === "api" && !/^(GET|POST|PUT|PATCH|DELETE)$/.test(verb)) continue;
    const key = `${r.app}\t${kind}\t${verb}\t${route}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const how = kind === "screen" ? (cfg.screens?.[route] ?? cfg.screens?.[r.label]) : undefined;
    const t: Target = { app: r.app, kind, label: r.label, path: r.path, method: kind === "screen" ? "GET" : verb, route, base: base.replace(/\/$/, ""), size: sizeOf(how?.size, route) };
    out.push(t);
    for (const [state, params] of Object.entries(how?.states ?? {})) out.push({ ...t, state, params });
  }
  // lists before the routes under them, so their ids can fill parameters
  return out.sort((a, b) => a.route.split("/").length - b.route.split("/").length || a.route.localeCompare(b.route));
}

export interface ShotsOptions {
  only?: "screens" | "api";
  app?: string;
  allowRemote?: boolean;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  playwright?: string; // a directory with playwright-core / playwright in node_modules, or the package itself
  progress?: (msg: string) => void;
  screens?: string[]; // only screens whose label or address contains one of these
  still?: boolean; // for comparing: the whole page, animations off, the clock stopped
  signedIn?: Set<string>; // screens known to need a session: not visited without one first
}

const STILL_TIME = new Date("2025-06-04T10:00:00Z");
/** The day it is while pictures are taken to compare: the one the config names, for the app's server as well, or one that's only the browser's. */
export function clockOf(cfg: ShotsConfig | null): { browser: Date; server: Date | null } {
  const day = cfg?.compare?.today;
  if (day === undefined) return { browser: STILL_TIME, server: null };
  const at = new Date(`${day}T10:00:00Z`);
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) throw new UserError(`${CONFIG_FILE}: "today" is a day, like "2027-03-01"; it says ${JSON.stringify(day)}`);
  return { browser: at, server: at };
}

const AT_ONCE = 3;
const nameOf = (t: { label: string; state?: string }) => (t.state ? `${t.label}${STATE}${t.state}` : t.label);
export async function takeShots(repo: string, db: DB, opts: ShotsOptions = {}): Promise<{ shots: Shot[]; spec: string | null }> {
  const cfg = loadConfig(repo);
  if (!cfg) throw new UserError(`No ${CONFIG_FILE}. Run \`cis shots --init\` to write one, then set each app's local address.`);
  const e = opts.env ?? process.env;
  const say = opts.progress ?? (() => {});
  const f = opts.fetch ?? fetch;
  const wanted = (t: Target) => !opts.screens?.length || opts.screens.some((w) => t.label.toLowerCase().includes(w.toLowerCase()) || t.route === w);
  const all = targets(db, cfg, opts.only, opts.app).filter(wanted);
  if (!all.length) throw new UserError(`Nothing to capture: no screens or API routes in the apps ${CONFIG_FILE} gives an address for (${Object.keys(cfg.apps ?? {}).join(", ") || "none"}).`);
  for (const t of all) if (!opts.allowRemote && !isLocal(t.base)) throw new UserError(`${t.base} isn't a local address. Shots send requests with your credentials: pass --allow-remote to use it anyway.`);
  const out = join(repo, SHOTS_DIR);
  mkdirSync(out, { recursive: true });
  const shots: Shot[] = [];
  const now = () => new Date().toISOString();
  const params = envAll(cfg.params, e);
  const seen = new Map<string, string>();

  // ---- API
  const apis = all.filter((t) => t.kind === "api");
  if (apis.length) {
    const headers: Record<string, string> = envAll(cfg.api?.headers, e);
    const auth = cfg.api?.auth;
    if (auth) {
      const [m, p] = auth.request.split(" ");
      const base = apis[0].base;
      const body = auth.form ? new URLSearchParams(envAll(auth.form, e)).toString() : JSON.stringify(auth.json ?? {});
      const res = await f(base + p, { method: m, headers: { "content-type": auth.form ? "application/x-www-form-urlencoded" : "application/json" }, body });
      if (!res.ok) throw new UserError(`Logging in to the API (${auth.request}) failed: ${res.status}`);
      const tok = (await res.json())?.[auth.token];
      if (!tok) throw new UserError(`The login response has no "${auth.token}"`);
      headers[auth.header ?? "authorization"] = `${auth.scheme ?? "Bearer"} ${tok}`;
    }
    for (const t of apis) {
      const configured = cfg.requests?.[`${t.method} ${t.route}`];
      const base: Shot = { app: t.app, label: t.label, path: t.path, kind: "api", url: `${t.method} ${t.route}`, at: now(), ok: false, status: null, ms: null };
      if (t.method !== "GET" && !configured) continue; // changes data: only when asked, with a body
      if (t.method === "GET" && UNSAFE.test(t.route) && !configured) {
        shots.push({ ...base, note: "not called: a GET that may end a session or remove something" });
        continue;
      }
      const path = fill(t.route, params, seen);
      if (!path) {
        shots.push({ ...base, note: `needs ${(t.route.match(/\{(\w+)|:(\w+)|\[(\w+)/g) ?? []).map((x) => x.replace(/[{:[]/, "")).join(", ")}: set it under "params"` });
        continue;
      }
      const t0 = Date.now();
      try {
        const h = { ...headers, ...envAll(configured?.headers, e) };
        let body: string | undefined;
        if (configured?.form) body = new URLSearchParams(envAll(configured.form, e)).toString();
        else if (configured?.json !== undefined) body = JSON.stringify(configured.json);
        if (body) h["content-type"] = configured?.form ? "application/x-www-form-urlencoded" : "application/json";
        const res = await f(t.base + path, { method: t.method, headers: h, body, signal: AbortSignal.timeout(15_000) });
        const text = await res.text();
        const ct = res.headers.get("content-type") ?? "";
        if (/json/.test(ct)) {
          try {
            remember(t.route, JSON.parse(text), seen);
          } catch {}
        }
        shots.push({ ...base, url: `${t.method} ${path}`, ok: res.ok, status: res.status, ms: Date.now() - t0, contentType: ct, body: redact(text).slice(0, 6000) });
        say(`  ${res.status} ${t.method} ${path}`);
      } catch (err) {
        shots.push({ ...base, url: `${t.method} ${path}`, ms: Date.now() - t0, note: `no response: ${(err as Error).message}` });
      }
    }
  }

  // ---- screens
  const screens = all.filter((t) => t.kind === "screen");
  let spec: string | null = null;
  if (screens.length) {
    const plan = screens.map((t) => {
      const path = fill(t.route, { ...params, ...envAll(t.params, e) }, seen);
      return { t, path, image: `${slug(t.app, t.state ? `${t.label}${STATE}${t.state}` : t.label)}.png` };
    });
    // a screen that takes an id, and has it in each of its states: the first one stands for it. When comparing, they speak for themselves
    for (const p of plan.filter((x) => !x.path && !x.t.state)) {
      const first = plan.find((x) => x.path && x.t.state && x.t.app === p.t.app && x.t.label === p.t.label);
      if (first && opts.still) plan.splice(plan.indexOf(p), 1);
      else if (first) p.path = first.path;
    }
    const login = cfg.login ? { base: cfg.apps?.[cfg.login.app ?? screens[0].app]?.replace(/\/$/, "") ?? screens[0].base, path: cfg.login.path, fields: cfg.login.fields, submit: cfg.login.submit, waitFor: cfg.login.waitFor } : null;
    spec = writeSpec(out, plan.filter((p) => p.path).map((p) => ({ name: p.t.state ? `${p.t.label}${STATE}${p.t.state}` : p.t.label, url: p.t.base + p.path, image: p.image, size: p.t.size })), login);
    for (const p of plan.filter((x) => !x.path)) shots.push({ app: p.t.app, label: p.t.label, path: p.t.path, kind: "screen", ...(p.t.state ? { state: p.t.state } : {}), url: p.t.route, at: now(), ok: false, status: null, ms: null, note: `needs ${(p.t.route.match(/:(\w+)|\[(\w+)|\{(\w+)/g) ?? []).map((x) => x.replace(/[{:[]/, "")).join(", ")}: set it under "params"` });
    const pw = await loadPlaywright(repo, opts.playwright ?? e.CIS_PLAYWRIGHT);
    const browser = await pw.chromium.launch().catch((err: Error) => {
      throw new UserError(`Playwright couldn't start Chromium: ${err.message.split("\n")[0]}. Install it with \`npx playwright install chromium\`.`);
    });
    // Logged out first: public screens (sign-in, sign-up) look like themselves, not like the redirect a session
    // gives them. Screens that send a visitor to sign in are visited again after logging in.
    const toLogin = (u: string) => (login ? new URL(u).pathname.replace(/\/$/, "") === login.path.replace(/\/$/, "") : false) || /\/(login|sign-?in|auth)\b/i.test(new URL(u).pathname);
    const session = async (logIn: boolean, size: Target["size"]) => {
      const ctx = await browser.newContext({ viewport: size, ...(size.width < 600 ? { isMobile: true, hasTouch: true } : {}), ...(opts.still ? { reducedMotion: "reduce" } : {}) });
      if (opts.still) await ctx.clock?.setFixedTime(clockOf(cfg).browser); // Playwright 1.45 and later
      const open = async () => {
        const page = await ctx.newPage();
        const errors: string[] = [];
        page.on("console", (m: any) => {
          if (m.type() === "error") errors.push(m.text().slice(0, 200));
        });
        page.on("pageerror", (err: Error) => errors.push(err.message.slice(0, 200)));
        return { page, errors };
      };
      const first = await open();
      const { page } = first;
      if (logIn && login) {
        say(`  logging in at ${login.base}${login.path}`);
        await signIn(page, cfg, login.base, e);
      }
      const visit = async (p: (typeof plan)[number], { page, errors }: typeof first): Promise<Shot> => {
        errors.length = 0;
        const url = p.t.base + p.path;
        const t0 = Date.now();
        const shot: Shot = { app: p.t.app, label: p.t.label, path: p.t.path, kind: "screen", ...(p.t.state ? { state: p.t.state } : {}), url, at: now(), ok: false, status: null, ms: null };
        try {
          const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
          await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => {});
          if (opts.still) await page.evaluate("document.fonts?.ready").catch(() => {});
          if (opts.still) await wholePage(page, join(out, p.image));
          else await page.screenshot({ path: join(out, p.image) });
          const words = opts.still ? String((await page.evaluate("document.body.innerText").catch(() => "")) ?? "").split(/[\n\t]+/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean) : null;
          const finalUrl = page.url();
          const moved = new URL(finalUrl).pathname !== new URL(url).pathname;
          Object.assign(shot, { ok: !!res && res.status() < 400 && !(moved && toLogin(finalUrl)), status: res?.status() ?? null, ms: Date.now() - t0, image: p.image, title: await page.title(), finalUrl, console: [...errors], ...(words ? { words } : {}) });
          if (moved) shot.note = `ended up at ${new URL(finalUrl).pathname}${toLogin(finalUrl) ? ": needs a session" + (login ? " (logging in didn't give one)" : ' (set "login" in the config)') : ""}`;
          say(`  ${shot.status ?? "—"} ${p.t.label}${p.t.state ? STATE + p.t.state : ""}${moved ? ` → ${new URL(finalUrl).pathname}` : ""}${logIn ? " (signed in)" : ""}`);
        } catch (err) {
          shot.note = `didn't load: ${(err as Error).message.split("\n")[0]}`;
        }
        return shot;
      };
      /** Several at a time: each only loads a page, and most of that is waiting. */
      const visitAll = async (ps: (typeof plan)[number][], done: (p: (typeof plan)[number], s: Shot) => void) => {
        const left = [...ps];
        const work = async (w: typeof first) => {
          for (let p = left.shift(); p; p = left.shift()) done(p, await visit(p, w));
        };
        const more = await Promise.all(Array.from({ length: Math.min(AT_ONCE, ps.length) - 1 }, open));
        await Promise.all([first, ...more].map(work));
      };
      return { visitAll, close: () => ctx.close() };
    };
    try {
      const taken = new Map<(typeof plan)[number], Shot>();
      const open = plan.filter((x) => x.path);
      for (const size of new Set(open.map((p) => `${p.t.size.width}x${p.t.size.height}`))) {
        const mine = open.filter((p) => `${p.t.size.width}x${p.t.size.height}` === size);
        const anon = await session(false, mine[0].t.size);
        await anon.visitAll(mine.filter((p) => !opts.signedIn?.has(nameOf(p.t))), (p, s) => taken.set(p, s));
        await anon.close();
        const again = login ? mine.filter((p) => !taken.has(p) || ((s) => s.finalUrl && toLogin(s.finalUrl) && !toLogin(s.url))(taken.get(p)!)) : [];
        if (again.length) {
          const signed = await session(true, mine[0].t.size);
          await signed.visitAll(again, (p, s) => taken.set(p, { ...s, signedIn: true }));
          await signed.close();
        }
      }
      shots.push(...open.map((p) => taken.get(p)!));
    } finally {
      await browser.close();
    }
  }
  saveShots(repo, shots);
  return { shots, spec };
}

/** Sign in as the config says, and wait until the sign-in page is left. */
export async function signIn(page: any, cfg: ShotsConfig, base: string, e: Record<string, string | undefined>) {
  const login = cfg.login;
  if (!login) throw new UserError(`${CONFIG_FILE} doesn't say how to sign in: add "login"`);
  await page.goto(base + login.path, { waitUntil: "domcontentloaded" });
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
  for (const [field, v] of Object.entries(login.fields)) await fillField(page, field, envValue(v, e));
  await clickSubmit(page, login.submit);
  // the page is idle the instant before the sign-in request goes out: wait to leave the login page instead
  const left = await page
    .waitForURL(login.waitFor ? `**${login.waitFor}` : (u: URL) => u.pathname.replace(/\/$/, "") !== login.path.replace(/\/$/, ""), { timeout: 15_000 })
    .then(() => true, () => false);
  if (!left) throw new UserError(`Logging in at ${login.path} didn't leave the login page within 15s: check the fields and "submit" in ${CONFIG_FILE}, and the credentials`);
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
}

/**
 * A picture of the whole page. Many apps scroll inside a frame that's as tall as the window, and a full-page picture
 * then ends at the fold: the window is made as tall as what's in the frame while it's taken.
 */
export async function wholePage(page: any, path: string): Promise<Buffer> {
  // Next.js puts a badge of its own on a page in development, which nobody else sees. One that reports an error stays
  await page.evaluate(`document.querySelectorAll("nextjs-portal").forEach((p) => p.shadowRoot && !p.shadowRoot.querySelector('[data-error="true"], [data-nextjs-dialog]') && (p.style.display = "none"))`).catch(() => {});
  const size = page.viewportSize?.();
  const more = Number(
    await page
      .evaluate(`Math.max(0, ...[...document.querySelectorAll("body *")].filter((e) => e.scrollHeight > e.clientHeight + 8 && e.clientHeight > innerHeight / 2 && e.clientWidth > innerWidth / 2 && /auto|scroll/.test(getComputedStyle(e).overflowY)).map((e) => e.scrollHeight - e.clientHeight))`)
      .catch(() => 0),
  );
  const grow = size && more ? Math.min(more, 6000) : 0;
  if (grow) {
    await page.setViewportSize({ width: size.width, height: size.height + grow });
    await page.waitForTimeout(150);
  }
  try {
    return await page.screenshot({ path, fullPage: true, animations: "disabled", caret: "hide" });
  } finally {
    if (grow) await page.setViewportSize(size);
  }
}

export async function fillField(page: any, field: string, value: string, wait = 15_000) {
  // a label, a placeholder, or a CSS selector; pages that render in the browser need a moment to show the form
  const deadline = Date.now() + wait;
  while (Date.now() < deadline) {
    for (const loc of [page.getByLabel(field, { exact: false }), page.getByPlaceholder(field, { exact: false }), page.locator(field)]) {
      try {
        if ((await loc.count()) > 0) {
          await loc.first().fill(value, { timeout: 5_000 });
          return;
        }
      } catch {}
    }
    await page.waitForTimeout(250);
  }
  throw new UserError(`The login page has no field "${field}" (tried its label, placeholder and as a selector)`);
}
async function clickSubmit(page: any, submit?: string) {
  if (submit) {
    const byRole = page.getByRole("button", { name: submit });
    if ((await byRole.count()) > 0) return byRole.first().click();
    return page.locator(submit).first().click();
  }
  return page.keyboard.press("Enter");
}

/** Playwright from the repo's own install (any package's node_modules), or the directory CIS_PLAYWRIGHT names. */
export async function loadPlaywright(repo: string, hint?: string): Promise<any> {
  const dirs: string[] = [];
  if (hint) dirs.push(resolve(hint));
  dirs.push(repo);
  try {
    for (const d of readdirSync(repo, { withFileTypes: true })) if (d.isDirectory() && !d.name.startsWith(".") && d.name !== "node_modules") {
      dirs.push(join(repo, d.name));
      try {
        for (const s of readdirSync(join(repo, d.name), { withFileTypes: true })) if (s.isDirectory() && s.name !== "node_modules") dirs.push(join(repo, d.name, s.name));
      } catch {}
    }
  } catch {}
  for (const d of dirs) {
    for (const pkg of ["playwright-core", "playwright"]) {
      for (const p of [join(d, "node_modules", pkg), d.endsWith(pkg) ? d : ""]) {
        if (p && existsSync(join(p, "package.json"))) {
          const main = existsSync(join(p, "index.mjs")) ? join(p, "index.mjs") : join(p, "index.js");
          const mod = await import(pathToFileURL(main).href);
          return mod.chromium ? mod : mod.default;
        }
      }
    }
  }
  throw new UserError("Screens need Playwright: install it in the repo (`npm i -D @playwright/test && npx playwright install chromium`) or set CIS_PLAYWRIGHT to a folder that has it in node_modules. API routes don't: `cis shots --only api`.");
}

/** The same steps as a Playwright test file, to copy into the repo's tests and run in CI. */
function writeSpec(out: string, screens: { name: string; url: string; image: string; size: { width: number; height: number } }[], login: { base: string; path: string; fields: Record<string, string>; submit?: string } | null): string {
  const q = (s: string) => JSON.stringify(s);
  const val = (v: string) => (/^\$\w+$/.test(v) ? `process.env.${v.slice(1)}!` : q(v));
  const lines = [
    "// Generated by `cis shots`: opens every screen and saves a screenshot. Copy it into your Playwright tests to",
    "// run in CI; regenerate after adding screens. Credentials come from environment variables, never this file.",
    'import { test, expect, type Page } from "@playwright/test";',
    "",
    "const SCREENS = [",
    ...screens.map((s) => `  { name: ${q(s.name)}, url: ${q(s.url)}, image: ${q(s.image)}, size: { width: ${s.size.width}, height: ${s.size.height} } },`),
    "];",
    "",
    "test.describe.configure({ mode: \"serial\" });",
    "let page: Page;",
    "test.beforeAll(async ({ browser }) => {",
    "  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });",
  ];
  if (login) {
    lines.push(`  await page.goto(${q(login.base + login.path)});`);
    for (const [k, v] of Object.entries(login.fields)) lines.push(`  await page.getByLabel(${q(k)}).or(page.getByPlaceholder(${q(k)})).first().fill(${val(v)});`);
    lines.push(login.submit ? `  await page.getByRole("button", { name: ${q(login.submit)} }).click();` : '  await page.keyboard.press("Enter");');
    lines.push('  await page.waitForLoadState("networkidle");');
  }
  lines.push("});", "test.afterAll(async () => page.close());", "");
  lines.push("for (const s of SCREENS) {", "  test(s.name, async () => {", "    const errors: string[] = [];", '    page.on("pageerror", (e) => errors.push(e.message));', "    await page.setViewportSize(s.size);", "    const res = await page.goto(s.url);", '    await page.waitForLoadState("networkidle");', '    await page.screenshot({ path: "shots/" + s.image });', "    expect(res?.status() ?? 0, s.url).toBeLessThan(400);", "    expect(errors, \"errors on \" + s.url).toEqual([]);", "  });", "}", "");
  const p = join(out, "screens.spec.ts");
  writeFileSync(p, lines.join("\n"));
  return p;
}

/** The commit the working tree is on, "-dirty" when it has changes (codeistory's own files aside). */
export function commitOf(repo: string): string | null {
  try {
    const sha = execFileSync("git", ["-C", repo, "rev-parse", "--short=12", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const dirty = execFileSync("git", ["-C", repo, "status", "--porcelain", "--", ".", ":(exclude).codeistory", ":(exclude)reqs"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return sha + (dirty ? "-dirty" : "");
  } catch {
    return null;
  }
}

export function saveShots(repo: string, taken: Shot[]) {
  // a screen has one picture that stands for it; its other states are shown beside it
  const shots = taken.filter((s) => !s.state).map((s) => {
    const states = taken.filter((x) => x.state && x.image && x.app === s.app && x.label === s.label && x.path === s.path);
    return states.length ? { ...s, gallery: [...states.map((x) => ({ image: x.image!, name: x.state!, at: x.at })), ...(s.gallery ?? [])] } : s;
  });
  const dir = join(repo, SHOTS_DIR);
  mkdirSync(dir, { recursive: true });
  const commit = commitOf(repo);
  for (const s of shots) if (commit && !s.commit) s.commit = commit;
  const all = loadShots(repo);
  const replaced = all.filter((s) => shots.some((n) => n.app === s.app && n.label === s.label && n.path === s.path));
  // what they replace is kept by the commit it was taken on: the "before" of a later change (#69)
  for (const old of replaced) {
    if (!old.commit || old.commit === commit) continue;
    const h = join(dir, "history", old.commit);
    mkdirSync(h, { recursive: true });
    // images can sit in subfolders (tests/… for UI-test screenshots): keep the same layout under history/
    for (const img of [old.image, ...(old.gallery ?? []).map((g) => g.image)]) {
      if (!img || !existsSync(join(dir, img))) continue;
      mkdirSync(dirname(join(h, img)), { recursive: true });
      copyFileSync(join(dir, img), join(h, img));
    }
    const mf = join(h, "manifest.json");
    const kept: Shot[] = existsSync(mf) ? JSON.parse(readFileSync(mf, "utf8")) : [];
    writeFileSync(mf, JSON.stringify([...kept.filter((k) => !(k.app === old.app && k.label === old.label && k.path === old.path)), old], null, 1));
  }
  // keep shots of other apps or kinds from earlier runs; replace the ones taken now
  const prev = all.filter((s) => !replaced.includes(s));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify([...prev, ...shots], null, 1));
}

/** Captures as they were at a commit this one descends from: the newest kept from base or before it. */
export function shotsBefore(repo: string, base: string): (Shot & { dir: string })[] {
  const seen = new Map<string, boolean>();
  const isAncestor = (c: string) => {
    if (!seen.has(c)) seen.set(c, !c.endsWith("-dirty") && gitlog.isAncestor(repo, c, base));
    return seen.get(c)!;
  };
  const out = new Map<string, Shot & { dir: string }>();
  const key = (s: Shot) => `${s.app}\t${s.label}\t${s.path}`;
  const consider = (s: Shot, dir: string) => {
    if (!s.commit || !isAncestor(s.commit)) return;
    const prev = out.get(key(s));
    if (!prev || prev.at < s.at) out.set(key(s), { ...s, dir });
  };
  for (const s of loadShots(repo)) consider(s, "");
  const hist = join(repo, SHOTS_DIR, "history");
  if (existsSync(hist)) {
    for (const c of readdirSync(hist)) {
      try {
        for (const s of JSON.parse(readFileSync(join(hist, c, "manifest.json"), "utf8")) as Shot[]) consider(s, `history/${c}/`);
      } catch {}
    }
  }
  return [...out.values()];
}

export function loadShots(repo: string): Shot[] {
  try {
    return JSON.parse(readFileSync(join(repo, SHOTS_DIR, "manifest.json"), "utf8"));
  } catch {
    return [];
  }
}

export function renderShots(shots: Shot[], spec: string | null): string {
  const out: string[] = [];
  const screens = shots.filter((s) => s.kind === "screen");
  const apis = shots.filter((s) => s.kind === "api");
  // refused for want of a session is how a protected route should answer, when nothing here logs in to the API
  const refused = (s: Shot) => s.kind === "api" && s.status === 401;
  if (screens.length) {
    out.push(`Screens: ${screens.filter((s) => s.image).length} of ${screens.length} captured`);
    for (const s of screens) out.push(`  ${s.image ? (s.ok ? "✓" : "✗") : "·"} ${s.label.replace(/^screen /, "").padEnd(32)} ${s.status ?? ""}${s.title ? `  "${s.title.slice(0, 40)}"` : ""}${s.console?.length ? `  ${s.console.length} console error${s.console.length === 1 ? "" : "s"}` : ""}${s.note ? `  ${s.note}` : ""}`);
  }
  if (apis.length) {
    out.push(`API: ${apis.filter((s) => s.status !== null).length} of ${apis.length} called`);
    for (const s of apis) out.push(`  ${s.status === null || refused(s) ? "·" : s.ok ? "✓" : "✗"} ${s.url.padEnd(44)} ${s.status ?? ""}${s.ms !== null ? ` ${s.ms}ms` : ""}${s.note ? `  ${s.note}` : refused(s) ? "  asks for a session" : ""}`);
    if (apis.some(refused)) out.push(`  To see what they answer, say how to log in under "api": { "auth": … } in ${CONFIG_FILE}.`);
  }
  out.push("", "Kept in .codeistory/shots; `cis view` shows them on each flow." + (spec ? ` As a Playwright test: ${spec}` : ""));
  return out.join("\n");
}
