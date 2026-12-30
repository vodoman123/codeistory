/**
 * Before and after pictures of what a change does to the screens.
 *
 * Two copies of the repo, one as it was (the commit this branch left the default branch at) and one as it is now,
 * are each run and photographed the same way, then compared pixel by pixel. Each screen that changed gets one
 * picture with both sides. The real files, index and screenshots aren't touched.
 *
 * How to run the app is in codeistory.shots.json, one of:
 *   "compare": { "start": "npm run dev -- --port {port}", "app": "web", "cwd": "apps/web" }
 *       a web app: started in each copy, every screen opened in a browser (with "login" and "params" as cis shots)
 *   "compare": { "run": "npx playwright test shots", "images": "test-results" }
 *       anything whose own tests save pictures (XCUITest, Compose, Maestro…): run in each copy, and the pictures
 *       in "images" (a folder, or an .xcresult) are matched by name
 *
 * A web app's versions are each photographed twice: what differs between two takes moves by itself (a carousel, a
 * random avatar). It isn't counted as a change when the screen moved before too, and the result says it was left out.
 * The version before doesn't change while a branch is worked on, so a web app's pictures of it are used again for an hour,
 * when nothing that goes into them differs. A person pressing "Take the pictures" always gets new ones.
 * With UI tests only the new version is, as they're slow ("once": true under "compare" for one take).
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { keptPicture, loadScreenAnswers, print } from "./agreed.ts";
import type { CardRange } from "./card.ts";
import * as gitlog from "./gitlog.ts";
import { build } from "./indexer.ts";
import { onlyDemo, outside } from "./demodata.ts";
import { inBrowser, journeysOf, routesOf, stepName, walk, type Journey, type StepAt, type StepTaken } from "./journeys.ts";
import { isTestPath } from "./parse.ts";
import { cloneFolder, copyRepo, relink, run, tail } from "./noticed.ts";
import { difference, filled, readPng, sideBySide, writePng, type Box } from "./png.ts";
import { clockEnv } from "./clock.ts";
import { clockOf, loadPlaywright, missingEnv, shotName, CONFIG_FILE, STATE, loadConfig, SHOTS_DIR, takeShots, type Shot, type ShotsConfig } from "./shots.ts";
import { connect, UserError } from "./store.ts";
import { bundleShots } from "./xcresult.ts";

export const OUT_DIR = join(".codeistory", "before-after");

export type Verdict = "changed" | "new" | "removed" | "same" | "couldn't compare";
export interface Compared {
  screen: string;
  verdict: Verdict;
  share: number | null; // of the picture's pixels
  box: Box | null;
  span?: [number, number]; // of a journey's wide pictures: from where to where they show anything
  web?: boolean; // opened in a browser, a point to a pixel: can be shown at its own size
  before: string | null; // absolute paths, so an agent can open them
  after: string | null;
  picture: string | null; // both sides in one image
  moves: boolean; // part of it changes by itself, and was left out
  notes: string[];
  print?: string; // fingerprints of the two pictures
  printBefore?: string;
  gone?: string[]; // what the screen said before and doesn't now, line by line
  came?: string[]; // and the other way round
  held?: { same: boolean; came: string[]; gone: string[] }; // the new version with the demo data as it was: looks as it did before, or what's different then
  step?: StepAt & { before: "done" | "stopped" | "missed" | null }; // of a journey: how it went, now and before
  words?: string[]; // what a step's page says now
  like?: string; // the last answered picture, when this one differs only in what moves by itself
}
export interface BeforeAfter {
  from: string;
  to: string;
  opened: boolean; // screens were opened and photographed, not reached by UI tests
  screens: Compared[];
  page: string;
  notes: string[];
  seconds: number;
  app: string | null; // of a web app
  base: string; // the commit it was compared with
  files: Record<string, string> | null; // what differed from it then, when it's of the working tree
  only: string[] | null; // the screens asked for, when not all
  taken: string;
}

export interface Taken {
  screen: string;
  file: string | null;
  again?: string | null;
  status?: number | null; // what the page answered
  note?: string;
  words?: string[]; // what it says
  wordsAgain?: string[];
  held?: { file: string; words?: string[] }; // the new version, with the demo data as it was
  step?: StepAt; // of a journey, rather than a screen that was opened
}

/** The lines on one screen and not on the other, leaving out what differs each time a screen is opened. */
export function linesOnly(there: Taken, here: Taken): string[] {
  const left = new Map<string, number>();
  for (const l of here.words ?? []) left.set(l, (left.get(l) ?? 0) + 1);
  const steady = there.wordsAgain && new Set(there.wordsAgain);
  const also = new Set(here.wordsAgain ?? []);
  return (there.words ?? []).filter((l) => {
    const n = left.get(l) ?? 0;
    if (n) left.set(l, n - 1);
    return !n && (!steady || steady.has(l)) && !(also.has(l) && !(here.words ?? []).includes(l));
  });
}

// words, notes, tests and our own files don't change what the app looks like
const NOT_APP = /^(reqs\/|\.github\/|\.codeistory\/|codeistory[.-])|\.(md|mdx?|txt)$/i;
/** The app's files that differ from a commit, with what's in them now. */
export function appFiles(repo: string, base: string): Record<string, string> {
  const changed = gitlog.git(repo, ["diff", "--name-only", "-z", "--no-renames", base], false).split("\0").concat(gitlog.untrackedFiles(repo));
  return Object.fromEntries(
    [...new Set(changed)].filter((p) => p && !NOT_APP.test(p) && !isTestPath(p)).sort().map((p) => {
      try {
        return [p, print(join(repo, p))];
      } catch {
        return [p, "gone"];
      }
    }),
  );
}

export const freePort = () =>
  new Promise<number>((ok, bad) => {
    const s = createServer();
    s.on("error", bad);
    s.listen(0, () => {
      const { port } = s.address() as { port: number };
      s.close(() => ok(port));
    });
  });

/** Start the app, and wait until it answers. */
export async function start(command: string, cwd: string, port: number, seconds: number, env: Record<string, string> = {}, today: Date | null = null): Promise<{ stop: () => Promise<void> }> {
  const win = process.platform === "win32";
  const child = spawn(command.replaceAll("{port}", String(port)), { cwd, shell: true, detached: !win, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v.replaceAll("{port}", String(port))])), ...clockEnv(today, env.NODE_OPTIONS ?? process.env.NODE_OPTIONS), PORT: String(port), BROWSER: "none", NODE_TEST_CONTEXT: undefined } });
  let output = "";
  let gone = false;
  const keep = (b: Buffer) => (output = (output + b).slice(-50_000));
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  const closed = new Promise<void>((done) => {
    child.on("error", (e) => ((output += e.message), (gone = true), done()));
    child.on("exit", () => ((gone = true), done()));
  });
  const kill = () => {
    try {
      if (win) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      else process.kill(-child.pid!, "SIGKILL");
    } catch {} // already gone
  };
  process.once("exit", kill);
  const stop = async () => {
    kill();
    await Promise.race([closed, new Promise((r) => setTimeout(r, 3000))]);
    process.removeListener("exit", kill);
  };
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until && !gone) {
    if (await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(30_000), redirect: "manual" }).then(() => true, () => false)) return { stop };
    await new Promise((r) => setTimeout(r, 300));
  }
  await stop();
  const said = output.trim() ? `\n${tail(output)}` : "";
  throw new UserError(gone ? `\`${command}\` stopped before it answered:${said}` : `\`${command}\` didn't answer on port ${port} within ${seconds}s. It has to listen on {port} (also in $PORT).${said}`);
}

const LOCKS = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];

/** The repo at a commit, with what git doesn't keep but running it needs: installed packages and .env files. */
function checkout(repo: string, sha: string, dir: string, notes: string[]): { stale: boolean } {
  // shares the repo's objects, and only reads them
  gitlog.git(repo, ["clone", "--quiet", "--shared", "--no-checkout", repo, dir]);
  gitlog.git(dir, ["checkout", "--quiet", "--detach", sha]);
  const files = gitlog.git(dir, ["ls-files"]).split("\n").filter(Boolean);
  let stale = false;
  const roots = new Set(["", ...files.filter((f) => /(^|\/)package\.json$/.test(f)).map((f) => f.slice(0, -"package.json".length))]);
  for (const r of roots) {
    const modules = join(repo, r, "node_modules");
    if (existsSync(modules) && !cloneFolder(modules, join(dir, r, "node_modules"))) cpSync(modules, join(dir, r, "node_modules"), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
    relink(modules, join(dir, r, "node_modules"));
    for (const l of LOCKS) {
      const [a, b] = [join(repo, r, l), join(dir, r, l)].map((p) => (existsSync(p) ? readFileSync(p, "utf8") : null));
      if (a !== b && (a !== null || b !== null)) stale = true;
    }
    if (!existsSync(join(repo, r))) continue;
    for (const f of readdirSync(join(repo, r))) {
      const to = join(dir, r, f);
      if (/^\.env(\.|$)/.test(f) && !existsSync(to) && statSync(join(repo, r, f)).isFile()) cpSync(join(repo, r, f), to);
    }
  }
  if (stale) notes.push("The installed packages changed too.");
  return { stale };
}

const IMAGE = /\.(png|jpe?g|webp|heic)$/i;
function picturesIn(where: string): Taken[] {
  if (!existsSync(where)) return [];
  if (/\.xcresult$/.test(where)) {
    const b = bundleShots(where);
    const name = (s: { path: string }) => basename(s.path, extname(s.path));
    const twice = (n: string) => b.shots.filter((s) => name(s) === n).length > 1;
    return b.shots.map((s) => ({ screen: twice(name(s)) ? `${name(s)} (${s.test})` : name(s), file: s.path }));
  }
  const out: Taken[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else if (IMAGE.test(e.name)) out.push({ screen: relative(where, join(d, e.name)).replace(IMAGE, "").split(sep).join("/"), file: join(d, e.name) });
    }
  };
  walk(where);
  return out;
}

export interface Options {
  screens?: string[];
  app?: string;
  playwright?: string;
  allowRemote?: boolean;
  fresh?: boolean; // take the version before again too
  wait?: number; // seconds for the app to start
  say?: (s: string) => void;
}

/**
 * The demo data: files that `start` names in what it runs before the app itself (`npm run seed && npm run dev`), or the
 * ones listed as "data" under "compare". A migration isn't data: it's part of what changed.
 */
export function dataFiles(side: string, how: NonNullable<ShotsConfig["compare"]>): string[] {
  if (how.data) return how.data;
  const cwd = join(side, how.cwd ?? "");
  let scripts: Record<string, string> = {};
  try {
    scripts = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).scripts ?? {};
  } catch {}
  const spelled = (step: string, deep = 0): string => (deep > 2 ? step : step.replace(/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:-\S+\s+)*([\w:.-]+)/g, (all, name) => (scripts[name] ? spelled(scripts[name], deep + 1) : all)));
  const steps = (how.start ?? "").split(/&&|;/).slice(0, -1).map((s) => spelled(s)).join(" ");
  const files = steps.split(/[\s'"=]+/).filter((t) => /\.\w+$/.test(t) && !/migrat|node_modules/i.test(t)).map((t) => relative(side, resolve(cwd, t)));
  return [...new Set(files)].filter((f) => !f.startsWith("..") && existsSync(join(side, f)) && statSync(join(side, f)).isFile());
}

/**
 * Click through the journeys twice, side by side. Each is on a copy and a start of its own: what one leaves behind (an
 * order, an account) isn't there for the other.
 */
export async function twice(browser: any, from: string, cfg: ShotsConfig, all: [string, Journey][], routeOf: (path: string) => string | null, opts: { wait?: number; say?: (s: string) => void }): Promise<{ looks: StepTaken[][]; stopped: string[] }> {
  const how = cfg.compare!;
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cis-walk-")));
  const clear = () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.once("exit", clear);
  try {
    const both = await Promise.allSettled([0, 1].map(async (i) => {
      const side = join(dir, String(i), basename(from));
      mkdirSync(dirname(side));
      copyRepo(from, side);
      const port = await freePort();
      const server = await start(how.start!, join(side, how.cwd ?? ""), port, opts.wait ?? 180, how.env, clockOf(cfg).server);
      try {
        const out = mkdtempSync(join(tmpdir(), "cis-walked-"));
        return { out, ...(await walk(browser, `http://localhost:${port}`, cfg, all, out, process.env, routeOf, i ? undefined : opts.say)) };
      } finally {
        await server.stop();
      }
    }));
    const bad = both.find((r) => r.status === "rejected");
    const done = both.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    // the pictures outlive the copies, for as long as this runs
    process.once("exit", () => done.forEach((d) => rmSync(d.out, { recursive: true, force: true })));
    if (bad) throw (bad as PromiseRejectedResult).reason;
    return { looks: done.map((d) => d.steps), stopped: [...new Set(done.flatMap((d) => d.stopped))] };
  } finally {
    process.removeListener("exit", clear);
    clear();
  }
}

/** The app `start` runs: the one that's named, or the only one with screens. */
export function appIn(db: ReturnType<typeof connect>, cfg: ShotsConfig, asked?: string): string {
  const withScreens = (db.prepare("SELECT DISTINCT app FROM entries WHERE kind = 'screen'").all() as { app: string }[]).map((r) => r.app);
  const apps = Object.keys(cfg.apps ?? {});
  const app = asked ?? cfg.compare?.app ?? (apps.filter((a) => withScreens.includes(a)).length === 1 ? apps.find((a) => withScreens.includes(a))! : withScreens.length === 1 ? withScreens[0] : null);
  if (!app) throw new UserError(`Which app does "start" run? Set "app" under "compare" to one of: ${(withScreens.length ? withScreens : apps).join(", ") || "(no app here has screens)"}`);
  return app;
}

export async function beforeAfter(repo: string, range: CardRange, opts: Options = {}): Promise<BeforeAfter> {
  const at = Date.now();
  const files = range.head ? undefined : appFiles(repo, range.base); // before copying: an edit meanwhile makes them old
  const say = opts.say ?? (() => {});
  const cfg = loadConfig(repo);
  const how = cfg?.compare;
  if (!cfg || !how || (!how.start && !how.run)) {
    throw new UserError(`${cfg ? `${CONFIG_FILE} doesn't say` : `No ${CONFIG_FILE} to say`} how to run the app. Add one of:\n  "compare": { "start": "npm run dev -- --port {port}" }           a web app (with its address under "apps": cis shots --init)\n  "compare": { "run": "<command>", "images": "<folder or .xcresult>" }   UI tests that save pictures`);
  }
  if (how.run && !how.images) throw new UserError(`"compare" has "run" but not "images": the folder (or .xcresult) the command saves its pictures in`);
  // before minutes of work, and all of it at once: without these there are no pictures
  if (!how.run) {
    const wants = [await loadPlaywright(repo, opts.playwright ?? process.env.CIS_PLAYWRIGHT).then(() => null, (e: Error) => e.message), missingEnv(repo, cfg)].filter(Boolean);
    if (wants.length) throw new UserError(wants.join("\n"));
  }
  const notes: string[] = [];
  const walks = how.start && !opts.screens?.length ? inBrowser(journeysOf(cfg)) : [];
  if (walks.length) onlyDemo(repo, cfg);
  else if (how.start) {
    const out = outside(repo, cfg);
    if (out.length) notes.push(`The app ran with settings that reach outside this computer (${out.slice(0, 4).map((o) => o.name).join(", ")}${out.length > 4 ? ` and ${out.length - 4} more` : ""}). Its screens were only opened, but anything "start" does first was done with them.`);
  }
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cis-before-after-")));
  const interrupted = () => {
    rmSync(dir, { recursive: true, force: true });
    process.exit(130);
  };
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  try {
    // the same folder name on both sides: some apps show it
    const sides = (["before", "after"] as const).map((s) => join(dir, s, basename(repo)));
    for (const s of sides) mkdirSync(dirname(s));
    say("Copying the app as it was and as it is now…");
    const { stale } = checkout(repo, range.base, sides[0], notes);
    const asItIs = (side: string) => {
      if (range.head) return void checkout(repo, range.head, side, []);
      copyRepo(repo, side);
      if (!existsSync(join(side, ".git"))) gitlog.git(side, ["init", "--quiet"]); // a worktree's isn't copied
    };
    asItIs(sides[1]);
    if (stale && how.install) {
      say("Installing the packages it had then…");
      const r = await run(how.install, join(sides[0], how.cwd ?? ""), 15 * 60_000);
      if (!r.ok) throw new UserError(`\`${how.install}\` failed for the version before:\n${tail(r.output)}`);
    } else if (stale) notes[notes.length - 1] += ` Both sides ran with today's; set "install" (such as "npm ci") under "compare" if that matters.`;

    let app: string | null = null;
    const held = async () => {
      const side = join(dir, "held", basename(repo));
      mkdirSync(dirname(side));
      asItIs(side);
      return side;
    };
    const taken = how.start ? await photograph(repo, sides, cfg, opts, notes, say, (a) => (app = a), range.base, held) : await fromTests(sides, how as { run: string; images: string }, say);
    // pictures the tests save can be a journey's steps: the first one that names it
    if (!how.start) for (const t of taken.flat()) for (const [journey, j] of journeysOf(cfg)) {
      const n = t.step ? -1 : j.steps.findIndex((s) => s.picture && s.picture.replace(IMAGE, "") === basename(t.screen));
      if (n >= 0) t.step = { journey, n: n + 1, say: j.steps[n].say, route: null };
    }
    say("Comparing…");
    return report(repo, range, taken, how, notes, at, { app, only: opts.screens, files });
  } finally {
    process.removeListener("SIGINT", interrupted);
    process.removeListener("SIGTERM", interrupted);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** A web app: start each side in turn on the same port, and open every screen. */
async function photograph(repo: string, sides: string[], cfg: ShotsConfig, opts: Options, notes: string[], say: (s: string) => void, ran: (app: string) => void, base: string, another: () => Promise<string>): Promise<Taken[][]> {
  const how = cfg.compare!;
  const apps = Object.keys(cfg.apps ?? {});
  const port = await freePort();
  const taken: Taken[][] = [];
  const key = beforeKey(sides[0], base, cfg, opts);
  let name = "";
  let noneBefore = false; // there was no app before: nothing to start or click through
  const onPort = (side: string, app: string) => writeFileSync(join(side, CONFIG_FILE), JSON.stringify({ ...cfg, apps: { ...cfg.apps, [app]: `http://localhost:${port}` } }));
  const shoot = async (side: string, db: ReturnType<typeof connect>, app: string, screens?: string[], signedIn?: Set<string>) => (await takeShots(side, db, { signedIn, only: "screens", app, screens, still: true, allowRemote: opts.allowRemote, playwright: opts.playwright ?? process.env.CIS_PLAYWRIGHT ?? repo })).shots;
  for (const [i, side] of sides.entries()) {
    const kept = i || opts.fresh ? null : loadBefore(repo, key);
    if (kept) {
      const ago = Math.round((Date.now() - kept.at) / 60_000);
      say(`Using the pictures of it as it was from ${ago < 1 ? "just now" : `${ago} minute${ago === 1 ? "" : "s"} ago`}…`);
      notes.push(`The pictures of the version before are from ${ago < 1 ? "just now" : `${ago} minute${ago === 1 ? "" : "s"} ago`}. If the data it shows changed since, take them again (--fresh).`);
      taken.push(kept.taken);
      continue;
    }
    say(i ? "Running it as it is now…" : "Running it as it was…");
    // what's already read doesn't need reading again
    const index = join(repo, ".codeistory", "index.db");
    mkdirSync(join(side, ".codeistory"), { recursive: true });
    if (existsSync(index)) cpSync(index, join(side, ".codeistory", "index.db"), { mode: constants.COPYFILE_FICLONE });
    await build(side, {});
    const db = connect(side);
    try {
      const withScreens = (db.prepare("SELECT DISTINCT app FROM entries WHERE kind = 'screen'").all() as { app: string }[]).map((r) => r.app);
      if (!i && !withScreens.length) {
        noneBefore = true;
        notes.push("The app had no screens before this change.");
        taken.push([]);
        continue;
      }
      const app = appIn(db, cfg, opts.app);
      if (!withScreens.includes(app)) {
        if (!i) {
          noneBefore = true;
          notes.push("The app had no screens before this change.");
          taken.push([]);
          continue;
        }
        throw new UserError(`No screens in '${app}'. With screens: ${withScreens.join(", ") || "none"}`);
      }
      ran((name = app));
      onPort(side, app);
      const server = await start(how.start!, join(side, how.cwd ?? ""), port, opts.wait ?? 180, how.env, clockOf(cfg).server);
      try {
        // the repo's own Playwright, for the side that may not have it yet
        const take = (signedIn?: Set<string>) => shoot(side, db, app, opts.screens, signedIn);
        const shots = await take().catch((e) => {
          if (!i && opts.screens?.length && /^Nothing to capture/.test((e as Error).message)) return [] as Shot[]; // a new screen
          throw e;
        });
        const from = join(side, SHOTS_DIR);
        const first = join(side, ".codeistory", "first");
        let again: Shot[] = [];
        if (shots.length) {
          cpSync(from, first, { recursive: true });
          again = await take(new Set(shots.filter((s) => s.signedIn).map((s) => (s.state ? `${s.label}${STATE}${s.state}` : s.label))));
        }
        taken.push(shots.map((s) => ({ words: s.words, wordsAgain: again.find((x) => shotName(x) === shotName(s))?.words, screen: shotName(s), file: s.image ? join(first, s.image) : null, again: s.image ? join(from, s.image) : null, status: s.status, note: s.note ?? (s.console?.length && i ? `errors in the console: ${s.console[0]}` : undefined) })));
        if (!i) keepBefore(repo, key, taken[0]);
      } finally {
        await server.stop();
      }
    } finally {
      db.close();
    }
  }
  await walked();
  await withOldData();
  const others = apps.filter((a) => a !== (opts.app ?? how.app) && cfg.apps![a]);
  if (others.length > 0 && apps.length > 1) notes.push(`Only one app was run from each version. Anything else it talks to was the same for both.`);
  return taken;

  /** Journeys, on starts of their own: they change the data, and each look has to begin with the same. */
  async function walked() {
    const all = opts.screens?.length ? [] : inBrowser(journeysOf(cfg));
    if (!all.length || !name) return;
    const was = (() => {
      try {
        return JSON.parse(gitlog.showFile(repo, base, CONFIG_FILE) ?? "{}").journeys as Record<string, Journey> | undefined;
      } catch {
        return undefined;
      }
    })();
    const gone = Object.keys(was ?? {}).filter((n) => !cfg.journeys![n]);
    if (gone.length) notes.push(`${gone.map((n) => `“${n}”`).join(", ")} ${gone.length === 1 ? "is a journey" : "are journeys"} this change takes out of ${CONFIG_FILE}, so ${gone.length === 1 ? "it wasn't" : "they weren't"} clicked through.`);
    const { chromium } = await loadPlaywright(repo, opts.playwright ?? process.env.CIS_PLAYWRIGHT);
    const browser = await chromium.launch();
    try {
      for (const [i, side] of sides.entries()) {
        if (!i && noneBefore) continue;
        if (!i && taken[0].some((t) => t.step)) continue; // kept from a moment ago
        if (!existsSync(join(side, ".codeistory", "index.db"))) continue;
        // a step that's done another way now is done the old way in the old version
        const steps = i ? all : all.map(([n, j]): [string, Journey] => [n, was?.[n] ?? j]);
        const db = connect(side);
        try {
          say(i ? "Clicking through the journeys as it is now…" : "Clicking through the journeys as it was…");
          const { looks, stopped } = await twice(browser, side, cfg, steps, routesOf(db, name), { wait: opts.wait, say });
          if (i && stopped.length) notes.push(`Stopped on the way out while clicking through: ${stopped.join(", ")}.`);
          const [first, second] = looks;
          taken[i].push(...first.map((s, n): Taken => ({ screen: stepName(s.journey, s.say), step: { journey: s.journey, n: s.n, say: s.say, route: s.route, ...(s.stopped ? { stopped: s.stopped } : {}), ...(s.missed ? { missed: true } : {}) }, file: s.file, again: second[n].stopped || second[n].missed ? null : second[n].file, words: s.words, wordsAgain: second[n].words, ...(s.stopped ? {} : second[n].stopped ? { note: `the second time it stopped here: ${second[n].stopped}` } : {}) })));
          if (!i) keepBefore(repo, key, taken[0]);
        } finally {
          db.close();
        }
      }
    } finally {
      await browser.close();
    }
  }

  /** Demo data that changed makes screens look different too: the new version is run once more with it as it was. */
  async function withOldData() {
    const [before, after] = taken;
    const data = dataFiles(sides[1], how).filter((f) => {
      const was = gitlog.showFile(repo, base, f);
      return was !== null && was !== readFileSync(join(sides[1], f), "utf8");
    });
    const same = (a: string, b: string) => readFileSync(a).equals(readFileSync(b));
    const differ = after.filter((a) => { const b = before.find((t) => t.screen === a.screen); return a.file && !a.step && b?.file && !(b.status && b.status >= 400) && existsSync(b.file) && !same(a.file, b.file); });
    if (!data.length || !differ.length) return;
    say(`Running it once more with the demo data as it was (${data.join(", ")})…`);
    try {
      const side = await another();
      for (const f of data) writeFileSync(join(side, f), gitlog.showFile(repo, base, f)!);
      await build(side, {});
      const db = connect(side);
      try {
        onPort(side, name);
        const server = await start(how.start!, join(side, how.cwd ?? ""), port, opts.wait ?? 180, how.env, clockOf(cfg).server);
        try {
          for (const s of await shoot(side, db, name, [...new Set(differ.map((d) => d.screen.split(STATE)[0]))])) {
            const a = differ.find((d) => d.screen === shotName(s));
            if (a && s.image && !(s.status && s.status >= 400)) a.held = { file: join(side, SHOTS_DIR, s.image), words: s.words };
          }
        } finally {
          await server.stop();
        }
      } finally {
        db.close();
      }
      notes.push(`The demo data changed too (${data.join(", ")}): the new version was also run with it as it was, to tell the two apart.`);
    } catch (e) {
      notes.push(`The demo data changed too (${data.join(", ")}), and the new version couldn't be run with it as it was, so a screen may look different only for that: ${(e as Error).message.split("\n")[0]}`);
    }
  }
}

const BEFORE = join(".codeistory", "before-kept");
const KEEP_MS = 60 * 60_000;
/** Everything that goes into the pictures of the version before, other than what's in its database. The number goes up when pictures are taken another way. */
function beforeKey(side: string, base: string, cfg: ShotsConfig, opts: Options): string {
  const roots = ["", ...gitlog.git(side, ["ls-files"]).split("\n").filter((f) => /(^|\/)package\.json$/.test(f)).map((f) => dirname(f))];
  const envs = [...new Set(roots)].flatMap((r) => readdirSync(join(side, r)).filter((f) => /^\.env(\.|$)/.test(f)).map((f) => join(r, f))).filter((f) => statSync(join(side, f)).isFile());
  const locks = [...new Set(roots)].flatMap((r) => [join(side, r, "node_modules", ".package-lock.json"), join(side, r, "node_modules", ".modules.yaml"), join(side, r, "node_modules", ".yarn-integrity")]).filter((f) => existsSync(f));
  return createHash("sha256").update(JSON.stringify([3, base, cfg, opts.app, opts.screens, opts.playwright, new Date().toDateString(), envs.map((f) => [f, print(join(side, f))]), locks.map(print)])).digest("hex");
}
function loadBefore(repo: string, key: string): { at: number; taken: Taken[] } | null {
  try {
    const k = JSON.parse(readFileSync(join(repo, BEFORE, "kept.json"), "utf8")) as { key: string; at: number; taken: Taken[] };
    const age = Date.now() - k.at;
    const files = k.taken.flatMap((t) => [t.file, t.again]).filter((f): f is string => !!f);
    if (k.key !== key || age < 0 || age > KEEP_MS || !files.every((f) => existsSync(join(repo, BEFORE, f)))) return null;
    const at = (f?: string | null) => (f ? join(repo, BEFORE, f) : null);
    return { at: k.at, taken: k.taken.map((t) => ({ ...t, file: at(t.file), again: at(t.again) })) };
  } catch {
    return null; // none, or not readable
  }
}
function keepBefore(repo: string, key: string, taken: Taken[]) {
  const dir = join(repo, BEFORE);
  rmSync(dir, { recursive: true, force: true }); // only ever holds what this wrote
  if (!taken.length || taken.some((t) => t.file === null && !t.step)) return; // something didn't load: worth another try
  mkdirSync(dir, { recursive: true });
  const put = (f: string | null | undefined, name: string) => (f && existsSync(f) ? (cpSync(f, join(dir, name)), name) : null);
  writeFileSync(join(dir, "kept.json"), JSON.stringify({ key, at: Date.now(), taken: taken.map((t, i) => ({ ...t, file: put(t.file, `${i}.png`), again: put(t.again, `${i}.again.png`) })) }));
}

/** Any app: run its own tests in each copy and collect the pictures they save. */
async function fromTests(sides: string[], how: { run: string; images: string; cwd?: string; once?: boolean }, say: (s: string) => void): Promise<Taken[][]> {
  const taken: Taken[][] = [];
  for (const [i, side] of sides.entries()) {
    const cwd = join(side, how.cwd ?? "");
    const images = resolve(cwd, how.images);
    if (!images.startsWith(side + sep)) throw new UserError(`"images" has to be a folder inside the repo, so that each version saves its own: ${how.images}`);
    rmSync(images, { recursive: true, force: true }); // in the copy: pictures from an earlier run would pass for new ones
    say(i ? "Running its tests as they are now…" : "Running its tests as it was…");
    const r = await run(how.run, cwd, 60 * 60_000);
    const pictures = picturesIn(images);
    if (!pictures.length) throw new UserError(`\`${how.run}\` saved no pictures in ${how.images} for the version ${i ? "after" : "before"}:\n${tail(r.output)}`);
    if (!r.ok) say(`  (the command failed there; using the ${pictures.length} pictures it saved)`);
    if (i && !how.once) {
      say("And once more, to see what moves by itself…");
      const first = join(side, ".codeistory", `first${extname(images)}`);
      mkdirSync(dirname(first), { recursive: true });
      renameSync(images, first);
      const kept = picturesIn(first);
      await run(how.run, cwd, 60 * 60_000);
      const again = picturesIn(images);
      taken.push(kept.map((p) => ({ ...p, again: again.find((a) => a.screen === p.screen)?.file })));
    } else taken.push(pictures);
  }
  return taken;
}

export function report(repo: string, range: CardRange, [before, after]: Taken[][], how: NonNullable<ShotsConfig["compare"]>, notes: string[], at: number, of: { app?: string | null; only?: string[]; files?: Record<string, string> } = {}): BeforeAfter {
  const out = join(repo, OUT_DIR);
  rmSync(out, { recursive: true, force: true }); // only ever holds what this command wrote
  mkdirSync(out, { recursive: true });
  const answers = loadScreenAnswers(repo);
  const names = [...new Set([...after, ...before].map((t) => t.screen))];
  const used = new Set<string>();
  const screens = names.map((screen): Compared => {
    let slug = screen.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "home";
    for (let n = 2; used.has(slug); n++) slug = `${slug.replace(/-\d+$/, "")}-${n}`;
    used.add(slug);
    const b = before.find((t) => t.screen === screen);
    const a = after.find((t) => t.screen === screen);
    const keep = (t: Taken | undefined, side: string) => {
      if (!t?.file || !existsSync(t.file)) return null;
      const to = join(out, `${slug}.${side}${extname(t.file).toLowerCase()}`);
      cpSync(t.file, to);
      return to;
    };
    const [errB, errA] = [b, a].map((t) => (t?.status && t.status >= 400 ? t.status : null));
    const c: Compared = { screen, verdict: "couldn't compare", share: null, box: null, before: keep(b, "before"), after: keep(a, "after"), picture: null, moves: false, ...(how.start ? { web: true } : {}), notes: [...(b?.note ? [`before: ${b.note}`] : []), ...(a?.note ? [`after: ${a.note}`] : [])] };
    const [fb, fa] = [c.before, c.after].map((f) => (f ? readFileSync(f) : null));
    // the same file, both times it was looked at: nothing to compare
    const still = (t: Taken | undefined, first: Buffer) => !t?.again || !existsSync(t.again) || readFileSync(t.again).equals(first);
    let [pb, pa] = fa && fb && fa.equals(fb) && still(a, fa) ? [null, null] : [fb, fa].map((f) => (f ? readPng(f) : null));
    const [stepB, stepA] = [b?.step, a?.step];
    if (stepA || stepB) {
      const s = (stepA ?? stepB)!;
      c.step = { ...s, before: !stepB ? null : stepB.stopped ? "stopped" : stepB.missed ? "missed" : "done" };
      if (a?.words) c.words = a.words;
    }
    const undone = (s?: StepAt) => !!s && !!(s.stopped || s.missed);
    if (undone(stepA)) {
      // the picture is of where it stopped, not of the step
      c.notes.push(stepA!.stopped ? `it stops here${c.step!.before === "done" ? " now, and didn't before" : ""}: ${stepA!.stopped}` : "not reached");
    } else if (undone(stepB) && a) {
      c.verdict = "new";
      c.before = null;
      [pb] = [null];
    } else if (errA || errB) {
      // an error page says nothing about the screen, even when both sides show the same one
      for (const [side, status] of [["before", errB], ["after", errA]] as const) if (status) c.notes.push(`${side}: ${screen} answered ${status}`);
      if (errB === 404 && a && !errA) c.verdict = "new";
      if (errA === 404 && b && !errB) c.verdict = "removed";
    } else if (c.before && c.after) {
      if (pa && pb) {
        const second = (t: Taken) => (t.again && existsSync(t.again) ? readPng(readFileSync(t.again)) : null);
        const [again, againBefore] = [second(a!), second(b!)];
        const { ignoreTop } = how;
        const restless = !!again && difference(pa, again, { ignoreTop }).pixels >= 20;
        // only the new version moves: that's a change, or something is unsteady. Either way, a person should see it.
        const newly = restless && !!againBefore && difference(pb, againBefore, { ignoreTop }).pixels < 20;
        if (newly && difference(pb, pa, { ignoreTop }).pixels < 20) {
          // the first look matched the old version by chance: the second is the one to show
          pa = again!;
          cpSync(a!.again!, c.after);
        }
        if (newly) c.notes.push("the new version looked different the second time it was opened, and the old one didn't");
        c.moves = restless && !newly;
        const d = difference(pb, pa, { moving: newly ? null : again, ignoreTop });
        c.verdict = d.pixels >= 20 ? "changed" : "same"; // fewer is a stray edge, not something a person would see
        [c.share, c.box] = [d.share, d.box];
        const old = c.verdict === "changed" && a!.held ? readPng(readFileSync(a!.held.file)) : null;
        // it was looked at once, so nothing is left out as moving by itself: at worst it's said to differ
        if (old) c.held = { same: difference(pb, old, { ignoreTop }).pixels < 20, came: b!.words ? linesOnly({ screen, ...a!.held! }, b!) : [], gone: b!.words ? linesOnly(b!, { screen, ...a!.held! }) : [] };
        // answered already? The same screen can come out a little different when part of it moves
        const said = answers.get(of.app ? `${of.app} ${screen}` : screen)?.last?.after;
        const kept = said ? keptPicture(repo, said, extname(c.after)) : null;
        if (kept && c.verdict === "changed" && existsSync(kept)) {
          const p = readPng(readFileSync(kept));
          if (p && difference(p, pa, { moving: again, ignoreTop: how.ignoreTop }).pixels < 20) c.like = said!;
        }
      } else c.verdict = fa!.equals(fb!) ? "same" : "couldn't compare";
    } else if (!b && c.after) c.verdict = "new";
    else if (!a && c.before) c.verdict = "removed";
    if (c.verdict === "changed" || ((c.verdict === "new" || c.verdict === "removed") && (pa || pb))) {
      c.picture = join(out, `${slug}.png`);
      writeFileSync(c.picture, writePng(sideBySide(pb, pa, c.verdict === "changed" ? c.box : null)));
    }
    if ((c.verdict === "changed" || (c.verdict === "same" && !c.moves)) && a?.words && b?.words) [c.gone, c.came] = [linesOnly(b, a), linesOnly(a, b)];
    const spans = c.step ? [pb, pa].flatMap((p) => (p && filled(p)) ?? []) : [];
    if (spans.length) c.span = [Math.min(...spans.filter((_, i) => i % 2 === 0)), Math.max(...spans.filter((_, i) => i % 2 === 1))];
    if (c.before) c.printBefore = print(c.before);
    if (c.after) c.print = print(c.after);
    return c;
  });
  const unseen = screens.filter((c) => c.verdict === "same" && c.gone?.length || c.verdict === "same" && c.came?.length);
  for (const c of unseen) notes.push(`${c.screen} looks the same in the picture, and its words differ: ${saysNow(c).join(". ")}.`);
  const order: Verdict[] = ["changed", "new", "removed", "couldn't compare", "same"];
  screens.sort((x, y) => order.indexOf(x.verdict) - order.indexOf(y.verdict) || (y.share ?? 0) - (x.share ?? 0));
  const res: BeforeAfter = { from: range.base.startsWith(range.baseRef) || range.baseRef.includes(range.base.slice(0, 7)) ? range.baseRef : `${range.baseRef} (${range.base.slice(0, 7)})`, to: range.headRef, opened: !!how.start, screens, page: join(out, "index.html"), notes, seconds: Math.round((Date.now() - at) / 1000), app: of.app ?? null, base: range.base, files: range.head ? null : (of.files ?? appFiles(repo, range.base)), only: of.only?.length ? of.only : null, taken: new Date(at).toISOString() };
  writeFileSync(res.page, page(res));
  writeFileSync(join(out, "result.json"), JSON.stringify(res, null, 1));
  return res;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** One file that opens anywhere: the pictures are inside it. */
function page(r: BeforeAfter): string {
  const data = (f: string) => `data:image/${/\.jpe?g$/.test(f) ? "jpeg" : extname(f).slice(1)};base64,${readFileSync(f).toString("base64")}`;
  const shown = r.screens.filter((s) => s.verdict !== "same");
  const same = r.screens.filter((s) => s.verdict === "same");
  const side = (f: string | null, label: string, none: string) => `<figure><figcaption>${label}</figcaption>${f ? `<img src="${data(f)}" alt="${label}">` : `<p>${none}</p>`}</figure>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Before and after</title><style>
:root{color-scheme:light dark;--ink:#1d1d1f;--soft:#5f6068;--paper:#fff;--line:#dcdce0}@media(prefers-color-scheme:dark){:root{--ink:#f2f2f4;--soft:#a5a6ae;--paper:#17171a;--line:#3a3a40}}
body{margin:0 auto;max-width:1500px;padding:32px 20px;font:16px/1.5 system-ui,sans-serif;color:var(--ink);background:var(--paper)}h1{font-size:28px;margin:0}h2{font-size:19px;margin:48px 0 4px;overflow-wrap:anywhere}p{margin:4px 0;color:var(--soft)}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:12px;align-items:start}figure{margin:0;min-width:0}figcaption{font-weight:600;margin-bottom:6px}img{max-width:100%;border:1px solid var(--line);display:block}
@media(max-width:700px){.pair{gap:8px}body{padding:20px 12px}}</style></head><body>
<h1>Before and after</h1><p>${esc(r.from)} → ${esc(r.to)}</p><p>${shown.length} of ${r.screens.length} screens to look at.</p>${r.notes.map((n) => `<p>${esc(n)}</p>`).join("")}
${shown.map((s) => `<section><h2>${esc(s.screen)}</h2><p>${esc(what(s))}</p><div class="pair">${side(s.before, "Before", s.verdict === "new" ? "Not there before." : "No picture.")}${side(s.after, "After", s.verdict === "removed" ? "Gone." : "No picture.")}</div></section>`).join("\n")}
${same.length ? `<h2>Looks the same${r.opened ? " when opened" : ""}</h2><p>${same.map((s) => esc(s.screen)).join(", ")}</p>${movingOf(r).length ? `<p>${esc(leftOut(movingOf(r)))}</p>` : ""}${r.opened ? "<p>Anything that only shows after a click or a tap wasn't looked at.</p>" : ""}` : ""}
</body></html>`;
}

/** What "looks the same" doesn't cover: screens where something moves, and was left out. */
export function leftOut(screens: string[]): string {
  return screens.length ? `Part of ${screens.join(", ")} looks different each time it's opened, so that part wasn't compared: it moves by itself, or opening one page changes what another shows.` : "";
}
const movingOf = (r: BeforeAfter) => r.screens.filter((s) => s.verdict === "same" && s.moves).map((s) => s.screen);

export function what(s: Compared): string {
  const pct = s.share === null ? "" : s.share < 0.001 ? "less than 0.1%" : `${(s.share * 100).toFixed(1)}%`;
  return [s.verdict === "changed" ? `${pct} of it changed` : s.verdict, ...(s.moves ? ["part of it looks different each time it's opened, and wasn't counted"] : []), ...s.notes].join("; ");
}

export const ONLY_DATA = "Looks as it did before when the demo data is as it was. Only something that shows with the new data could be new here.";
/** What's different on a screen, apart from what only the new demo data brings. */
export function byData(s: { gone?: string[]; came?: string[]; held?: Compared["held"] }): { only: boolean; gone: string[]; came: string[]; data: string[] } {
  const [gone, came] = [s.gone ?? [], s.came ?? []];
  if (!s.held) return { only: false, gone, came, data: [] };
  const h = s.held;
  return { only: h.same, gone: gone.filter((l) => h.gone.includes(l)), came: came.filter((l) => h.came.includes(l)), data: came.filter((l) => !h.came.includes(l)) };
}

/** What a changed screen says no longer, and what it says now, each in a line. */
export function saysNow(s: { gone?: string[]; came?: string[]; held?: Compared["held"] }): string[] {
  const list = (ls: string[]) => ls.slice(0, 12).map((l) => `“${l.length > 100 ? `${l.slice(0, 99)}…` : l}”`).join(", ") + (ls.length > 12 ? ` and ${ls.length - 12} more` : "");
  const p = byData(s);
  if (p.only) return [ONLY_DATA];
  return [...(p.gone.length ? [`No longer says ${list(p.gone)}`] : []), ...(p.came.length ? [`Now says ${list(p.came)}`] : []), ...(p.data.length ? [`Now says, with the new demo data: ${list(p.data)}`] : [])];
}

export function renderBeforeAfter(r: BeforeAfter): string {
  const out = [`Before: ${r.from}. After: ${r.to}.`, ""];
  const shown = r.screens.filter((s) => s.verdict !== "same");
  for (const s of shown) out.push(`  ${s.screen}  ${what(s)}`, ...saysNow(s).map((l) => `    ${l}`), ...(s.picture ? [`    ${s.picture}`] : [s.before, s.after].filter(Boolean).map((f) => `    ${f}`)));
  const same = r.screens.length - shown.length;
  const opened = r.opened ? " when opened" : "";
  if (!shown.length) out.push(`All ${same} screens look the same${opened}.`);
  else if (same) out.push("", `${same} other${same === 1 ? " looks" : "s look"} the same${opened}.`);
  if (movingOf(r).length) out.push(leftOut(movingOf(r)));
  if (same && r.opened) out.push(`Anything ${r.screens.some((s) => s.step) ? "else that" : "that only"} shows after a click or a tap wasn't looked at.`);
  out.push(...r.notes, "", `All of them side by side: ${r.page}  (${r.seconds}s)`);
  return out.join("\n");
}
