/**
 * `cis journeys`: click through the app as it is now, twice, and keep a picture of each step for a person to say
 * "that's right" to. Twice, each on its own start of the app, because a picture that comes out differently on its own
 * can't show later what a change did.
 *
 * With no journeys written yet it says what the project already has to make them from: tests that drive the app and the
 * pictures they saved, demo data, and the settings that reach outside this computer.
 *
 * A person's answer is a file in reqs/agreed/, like one about a screen, and holds while the journey's steps are the same.
 */

import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { loadScreenAnswers, print, recordScreen } from "./agreed.ts";
import { appIn, twice } from "./beforeafter.ts";
import { onlyDemo, outside, outsideLines } from "./demodata.ts";
import { inBrowser, journeysOf, routesOf, type Journey, type StepAt, type StepTaken } from "./journeys.ts";
import { difference, filled, readPng } from "./png.ts";
import { commitOf, CONFIG_FILE, loadConfig, loadPlaywright, loadShots, missingEnv, SHOTS_DIR, type ShotsConfig } from "./shots.ts";
import { devServer } from "./stack.ts";
import { loadNamed } from "./testshots.ts";
import { UserError, type DB } from "./store.ts";

export const JOURNEYS_DIR = join(".codeistory", "journeys");
const SUBJECT = "journey ";
export const journeySubject = (name: string) => SUBJECT + name;

export interface StepShown extends StepAt {
  image: string | null; // a file in .codeistory/journeys
  steady: boolean; // it came out the same both times
  print?: string; // what it looked like and said
  span?: [number, number]; // of a wide picture: from where to where it shows anything
  nothing?: true; // it looks just as the step before: did it do anything?
}
export interface JourneyRun {
  id: string;
  at: string;
  commit: string | null;
  seconds: number;
  steps: StepShown[];
  plans: Record<string, string>; // each journey's steps as they were run
  sent: string[]; // what a page tried to send to another host, and was stopped
  unwalked: string[]; // screens no journey reaches
}
const short = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0, 12);
/** What a person's answer is about: how it's opened, then each step and what it does. In parts, so that a step added later is known from the ones they agreed to. */
const planOf = (j: Journey) => [short([j.size ?? null, !!j.signedIn]), ...j.steps.map(({ for: _, ...s }) => short(s))].join(".");

export function loadRun(repo: string): JourneyRun | null {
  try {
    return JSON.parse(readFileSync(join(repo, JOURNEYS_DIR, "result.json"), "utf8"));
  } catch {
    return null;
  }
}

/** The pictures the project's UI tests saved and `cis shots --from` read in, by name. */
function fromTests(repo: string): Map<string, { file: string; route: string | null }> {
  const out = new Map<string, { file: string; route: string | null }>();
  for (const s of loadShots(repo))
    for (const g of s.gallery ?? []) {
      const at = { file: join(repo, SHOTS_DIR, g.image), route: s.label.replace(/^screen /, "") };
      for (const n of [g.name, basename(g.name, extname(g.name))]) if (!out.has(n)) out.set(n, at);
    }
  for (const [n, f] of Object.entries(loadNamed(repo))) if (!out.has(n)) out.set(n, { file: join(repo, SHOTS_DIR, f), route: null });
  return out;
}

const differs = (a: string, b: string) => {
  const [x, y] = [readFileSync(a), readFileSync(b)];
  if (x.equals(y)) return false;
  const [p, q] = [readPng(x), readPng(y)];
  return !p || !q || difference(p, q).pixels >= 20;
};

export async function runJourneys(repo: string, db: DB, opts: { names?: string[]; playwright?: string; app?: string; wait?: number; say?: (s: string) => void } = {}): Promise<JourneyRun> {
  const at = Date.now();
  const say = opts.say ?? (() => {});
  const cfg = loadConfig(repo);
  const all = journeysOf(cfg);
  if (!cfg || !all.length) throw new UserError(`No journeys in ${CONFIG_FILE} yet.`);
  const unknown = (opts.names ?? []).filter((n) => !all.some(([x]) => x === n));
  if (unknown.length) throw new UserError(`No journey called “${unknown[0]}”. There ${all.length === 1 ? "is" : "are"}: ${all.map(([n]) => n).join(", ")}`);
  const asked = (n: string) => !opts.names?.length || opts.names.includes(n);
  const web = inBrowser(all).filter(([n]) => asked(n));
  const steps: StepShown[] = [];
  const was = loadRun(repo);
  // one that comes out as it did last time keeps its fingerprint, though a pixel or two differ
  const printed = (journey: string, sayIt: string, file: string | null, said: string[], stopped?: string) => {
    const words = createHash("sha256").update([...said, stopped ?? ""].join("\n")).digest("hex").slice(0, 8);
    const old = was?.steps.find((s) => s.journey === journey && s.say === sayIt);
    const kept = old?.image ? join(repo, JOURNEYS_DIR, old.image) : null;
    if (file && old?.print?.endsWith(`.${words}`) && kept && existsSync(kept) && !differs(kept, file)) return old.print;
    return `${file ? print(file) : ""}.${words}`;
  };
  let sent: string[] = [];
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cis-journeys-")));
  const interrupted = () => {
    rmSync(dir, { recursive: true, force: true });
    process.exit(130);
  };
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  const pics = join(dir, "pictures");
  mkdirSync(pics);
  try {
    if (web.length) {
      if (!cfg.compare?.start) throw new UserError(`${CONFIG_FILE} doesn't say how to start the app: "compare": { "start": "npm run dev -- --port {port}" }. Put the demo data in first, as in "npm run seed && npm run dev -- --port {port}".`);
      onlyDemo(repo, cfg);
      const pw = await loadPlaywright(repo, opts.playwright ?? process.env.CIS_PLAYWRIGHT);
      const lacks = missingEnv(repo, cfg);
      if (lacks) throw new UserError(lacks);
      const app = appIn(db, cfg, opts.app);
      const routeOf = routesOf(db, app);
      const takes: StepTaken[][] = [];
      const browser = await pw.chromium.launch();
      try {
        say("Starting it twice, and clicking through each…");
        const r = await twice(browser, repo, cfg, web, routeOf, { wait: opts.wait, say });
        takes.push(...r.looks);
        sent = r.stopped;
      } finally {
        await browser.close();
      }
      takes[0].forEach((s, i) => {
        const again = takes[1][i];
        const image = s.file ? `${all.findIndex(([n]) => n === s.journey) + 1}-${s.n}.png` : null;
        if (image) cpSync(s.file!, join(pics, image));
        const steady = !s.stopped === !again.stopped && !s.file === !again.file && (!s.file || !differs(s.file, again.file!)) && s.words.join("\n") === again.words.join("\n");
        const last = takes[0][i - 1];
        const nothing = !!s.file && !s.stopped && last?.journey === s.journey && !!last.file && s.words.join("\n") === last.words.join("\n") && !differs(last.file, s.file);
        const pic = s.file ? readPng(readFileSync(s.file)) : null;
        const span = pic && filled(pic);
        steps.push({ print: printed(s.journey, s.say, s.file, s.words, s.stopped), ...(span ? { span } : {}), ...(nothing ? { nothing: true as const } : {}), ...(s.asked ? { asked: s.asked } : {}), journey: s.journey, n: s.n, say: s.say, route: s.route, ...(s.stopped || again.stopped ? { stopped: s.stopped ?? `the second time, ${again.stopped}`, offers: s.offers ?? again.offers } : {}), ...(s.missed ? { missed: true as const } : {}), image, steady });
      });
    }
    const have = fromTests(repo);
    for (const [k, [name, j]] of all.entries()) {
      if (!j.steps[0].picture || !asked(name)) continue;
      j.steps.forEach((s, i) => {
        const p = have.get(s.picture!);
        const there = p && existsSync(p.file) ? p : null;
        const image = there ? `${k + 1}-${i + 1}${extname(there.file).toLowerCase()}` : null;
        if (there) cpSync(there.file, join(pics, image!));
        steps.push({ journey: name, n: i + 1, say: s.say, route: there?.route ?? null, image, steady: true, ...(there ? { print: printed(name, s.say, there.file, []) } : { stopped: `no picture called “${s.picture}” has been read in: cis shots --from <the folder or .xcresult the UI tests save in>` }) });
      });
    }
    const plans = Object.fromEntries(all.filter(([n]) => asked(n)).map(([n, j]) => [n, planOf(j)]));
    for (const [k, [name, j]] of all.entries()) {
      if (asked(name) || was?.plans[name] !== planOf(j)) continue;
      plans[name] = planOf(j);
      for (const s of was.steps.filter((x) => x.journey === name)) {
        const image = s.image && existsSync(join(repo, JOURNEYS_DIR, s.image)) ? `${k + 1}-${s.n}${extname(s.image)}` : null;
        if (image) cpSync(join(repo, JOURNEYS_DIR, s.image!), join(pics, image));
        steps.push({ ...s, image });
      }
    }
    const order = new Map(all.map(([n], i) => [n, i]));
    steps.sort((a, b) => order.get(a.journey)! - order.get(b.journey)! || a.n - b.n);
    const reached = new Set(steps.map((s) => s.route));
    const screens = (db.prepare("SELECT DISTINCT label FROM entries WHERE kind = 'screen'").all() as { label: string }[]).map((r) => r.label.replace(/^screen /, ""));
    const run: JourneyRun = { id: createHash("sha1").update(`${at}`).digest("hex").slice(0, 12), at: new Date(at).toISOString(), commit: commitOf(repo), seconds: Math.round((Date.now() - at) / 1000), steps, plans, sent, unwalked: screens.filter((s) => !reached.has(s)) };
    writeFileSync(join(pics, "result.json"), JSON.stringify(run, null, 1));
    const to = join(repo, JOURNEYS_DIR);
    rmSync(to, { recursive: true, force: true }); // only ever holds what this wrote
    mkdirSync(join(repo, ".codeistory"), { recursive: true });
    try {
      renameSync(pics, to);
    } catch {
      cpSync(pics, to, { recursive: true }); // another disk
    }
    return run;
  } finally {
    process.removeListener("SIGINT", interrupted);
    process.removeListener("SIGTERM", interrupted);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** The journeys `cis journeys` has clicked through as they're written now. */
export function journeysRun(repo: string): Set<string> {
  try {
    const plans = loadRun(repo)?.plans ?? {};
    return new Set(journeysOf(loadConfig(repo)).filter(([n, j]) => plans[n] === planOf(j)).map(([n]) => n));
  } catch {
    return new Set(); // a config that can't be read
  }
}

export interface JourneyShown {
  name: string;
  phone: boolean;
  steps: (StepShown & { from: "browser" | "tests"; added?: true; differs?: true })[]; // added: since a person agreed to the rest; differs: from when it was sent back
  gone: number; // steps they agreed to that aren't there now
  ran: boolean; // the pictures are of these steps
  state: "open" | "right" | "sent back";
  by: string | null;
  at: string | null;
  back: string | null; // who sent it back, now that it looks different
  asks: string[]; // said to be wrong, and nobody has said it's done
}
export interface JourneysView {
  run: { id: string; at: string; stale: boolean; sent: string[]; unwalked: string[] } | null;
  journeys: JourneyShown[];
  wrong: string | null; // the config can't be read
  has: Survey | null; // when there are none yet
}

export function journeysView(repo: string, db: DB): JourneysView {
  let all: [string, Journey][] = [];
  let wrong: string | null = null;
  try {
    all = journeysOf(loadConfig(repo));
  } catch (e) {
    wrong = (e as Error).message;
  }
  const run = loadRun(repo);
  const answers = loadScreenAnswers(repo);
  return {
    run: run && { id: run.id, at: run.at, stale: run.commit !== commitOf(repo), sent: run.sent, unwalked: run.unwalked },
    wrong,
    has: all.length || wrong ? null : survey(repo, db),
    journeys: all.map(([name, j]) => {
      const plan = planOf(j);
      const ran = run?.plans[name] === plan;
      const a = answers.get(journeySubject(name));
      const same = a?.last?.after === plan;
      const mine = ran ? run!.steps.filter((s) => s.journey === name) : [];
      // sent back, and a step looks different since: they're asked again
      const saw = same && ran && a!.last!.decision === "sent back" ? a!.last!.saw : null;
      const differs = mine.map((s, i) => !!saw?.[i] && s.steady && !!s.print && s.print !== saw[i]);
      const back = differs.includes(true);
      const holds = same && !back;
      // what they agreed to before, against what's there now
      const [open, ...was] = !holds && a?.last?.decision === "agreed" ? (a.last.after ?? "").split(".") : [];
      const [opened, ...now] = plan.split(".");
      const known = was.length > 0 && open === opened;
      const mark = (n: number) => (known && !was.includes(now[n - 1]) ? { added: true as const } : {});
      const from = j.steps[0].picture ? ("tests" as const) : ("browser" as const);
      return {
        name,
        phone: !!j.size && j.size !== "laptop" && (j.size === "phone" || Number(j.size.split("x")[0]) < 600),
        steps: ran ? mine.map((s, i) => ({ ...s, from, ...mark(s.n), ...(differs[i] ? { differs: true as const } : {}) })) : j.steps.map((s, i) => ({ journey: name, n: i + 1, say: s.say, route: null, image: null, steady: true, from, ...mark(i + 1) })),
        gone: known ? was.filter((x) => !now.includes(x)).length : 0,
        ran,
        state: !holds ? "open" : a!.last!.decision === "agreed" ? "right" : "sent back",
        by: holds ? a!.last!.by : null,
        at: holds ? a!.last!.at : null,
        back: back ? a!.last!.by : null,
        asks: (a?.asks ?? []).map((x) => x.note),
      };
    }),
  };
}

/** For the app's menu: whether there are any, or screens to make them of, and how many wait for a person. */
export function journeysCount(repo: string, db: DB): { open: number } | null {
  let any = true;
  try {
    any = journeysOf(loadConfig(repo)).length > 0;
  } catch {}
  if (!any) return db.prepare("SELECT 1 FROM entries WHERE kind = 'screen' LIMIT 1").get() ? { open: 0 } : null;
  return { open: journeysView(repo, db).journeys.filter((j) => j.ran && j.state === "open").length };
}

/** A person says a journey is what the app should do, or what's wrong with it. */
export function decideJourney(repo: string, db: DB, b: { name: string; run: string; decision: string; note?: string; met?: string[] }): JourneyShown {
  if (b.decision !== "right" && b.decision !== "wrong") throw new UserError("decision is right or wrong");
  const note = (b.note ?? "").trim();
  if (b.decision === "wrong" && !note) throw new UserError("say what's wrong: it's the agent's next instruction");
  const read = () => journeysView(repo, db);
  const v = read();
  const j = v.journeys.find((x) => x.name === b.name);
  if (!j || !j.ran || v.run?.id !== b.run) throw new UserError("This journey changed since you opened the page: reload it and look again.");
  const broken = j.steps.find((s) => s.stopped);
  if (b.decision === "right" && broken) throw new UserError(`It stops at “${broken.say}”, so there's no telling whether the rest is right.`);
  recordScreen(repo, { subject: journeySubject(b.name), for: [], before: null, after: loadRun(repo)!.plans[b.name], decision: b.decision === "right" ? "agreed" : "sent back", ...(note ? { note } : {}), met: b.met?.filter((x) => j.asks.includes(x)) ?? (b.decision === "right" ? j.asks : []), saw: j.steps.map((s) => (s.steady ? (s.print ?? null) : null)) }, null);
  return read().journeys.find((x) => x.name === b.name)!;
}

export interface Survey {
  start: string | null; // the command that runs it, as its scripts have it
  tests: { path: string; names: string[] }[]; // tests that drive the app
  pictures: number; // that they saved and are read in
  data: string[]; // files and scripts that look like demo data
  outside: string[]; // settings that reach outside this computer
  screens: string[];
}
const DRIVES = /\b(XCUIApplication|createComposeRule|createAndroidComposeRule|ActivityScenario|onNodeWith\w+|page\.(goto|getBy\w+|click)|cy\.(visit|get)|element\(by\.|browser\.url)\b/;
/** What the project has to make journeys from. Read, never run. */
export function survey(repo: string, db: DB): Survey {
  const files = (db.prepare("SELECT path, is_test FROM files").all() as { path: string; is_test: number }[]);
  const read = (p: string) => {
    try {
      return readFileSync(join(repo, p), "utf8");
    } catch {
      return "";
    }
  };
  const tests = files
    .filter((f) => f.is_test || /(^|\/)(e2e|cypress|playwright|\.?maestro)\//.test(f.path))
    .map((f) => ({ path: f.path, text: read(f.path) }))
    .filter((f) => DRIVES.test(f.text))
    .map((f) => ({ path: f.path, names: [...f.text.matchAll(/^\s*(?:it|test)(?:\.\w+)?\(\s*(["'`])(.+?)\1|\bfunc (test\w+)|\bfun (`[^`]+`|\w+)\s*\(/gm)].map((m) => m[2] ?? m[3] ?? m[4].replace(/`/g, "")).slice(0, 40) }));
  let scripts: Record<string, string> = {};
  try {
    scripts = JSON.parse(read("package.json")).scripts ?? {};
  } catch {}
  const run = ["dev", "web", "start"].find((k) => scripts[k]);
  const cfg: ShotsConfig = (() => { try { return loadConfig(repo) ?? {}; } catch { return {}; } })();
  return {
    start: cfg.compare?.start ?? (run ? `npm run ${run}` : (devServer(repo, "")?.why ?? null)),
    tests,
    pictures: loadShots(repo).reduce((n, s) => n + (s.gallery?.length ?? 0), 0),
    data: [...Object.keys(scripts).filter((k) => /seed|fixture|demo/i.test(k)).map((k) => `npm run ${k}`), ...files.map((f) => f.path).filter((p) => /(^|\/)[\w.-]*(seed|fixture|demo[-_]?data|mock[-_]?data)[\w.-]*\.\w+$/i.test(p))].slice(0, 20),
    outside: outsideLines(outside(repo, cfg)),
    screens: (db.prepare("SELECT DISTINCT label FROM entries WHERE kind = 'screen'").all() as { label: string }[]).map((r) => r.label.replace(/^screen /, "")),
  };
}

export function renderSurvey(s: Survey): string {
  const some = (xs: string[], n = 12) => `${xs.slice(0, n).join(", ")}${xs.length > n ? ` and ${xs.length - n} more` : ""}`;
  return [
    `No journeys yet. They go in ${CONFIG_FILE}; to make them from, this project has:`,
    `  Runs with     ${s.start ?? "nothing found: say how under \"compare\": { \"start\": … }"}`,
    `  UI tests      ${s.tests.length ? "" : "none that drive the app"}`.trimEnd(),
    ...s.tests.slice(0, 12).map((t) => `    ${t.path}${t.names.length ? `: ${some(t.names, 8)}` : ""}`),
    `  Their pictures  ${s.pictures ? `${s.pictures} read in` : "none read in (cis shots --from <folder or .xcresult>)"}`,
    `  Demo data     ${some(s.data) || "none found"}`,
    `  Screens       ${s.screens.length ? some(s.screens, 30) : "none found"}`,
    ...(s.outside.length ? ["  Reaches outside this computer, so each needs a demo value or a person's word before the app is clicked through:", ...s.outside.map((o) => `    ${o}`)] : ["  No setting reaches outside this computer. What the code reaches without one can't be seen here."]),
  ].join("\n");
}

/** What's different from the journey they agreed to. */
export function sinceAgreed(j: JourneyShown): string {
  const added = j.steps.filter((s) => s.added).map((s) => s.n);
  const n = (k: number) => `${k} step${k === 1 ? "" : "s"}`;
  return [added.length ? `step${added.length === 1 ? "" : "s"} ${added.join(", ")} ${added.length === 1 ? "is" : "are"} new or changed since it was agreed` : "", j.gone ? `${n(j.gone)} of what was agreed ${j.gone === 1 ? "isn't" : "aren't"} there now` : ""].filter(Boolean).join("; ");
}

export function renderJourneys(repo: string, v: JourneysView): string {
  if (v.wrong) return v.wrong;
  if (v.has) return renderSurvey(v.has);
  const out: string[] = [];
  for (const j of v.journeys) {
    out.push("", `${j.name}  ${!j.ran ? "not run as it's written now" : j.state === "right" ? `right, says ${j.by}` : j.state === "sent back" ? `not right, says ${j.by}` : j.back ? `looks different since ${j.back} sent it back (step${j.steps.filter((s) => s.differs).length === 1 ? "" : "s"} ${j.steps.filter((s) => s.differs).map((s) => s.n).join(", ")}): waiting for a person to say whether it's right now` : `waiting for a person to say it's right${j.steps.some((s) => s.added) || j.gone ? `: ${sinceAgreed(j)}` : ""}`}`);
    for (const s of j.steps) out.push(`  ${s.stopped ? "✗" : s.missed || !j.ran ? "·" : "✓"} ${s.n}. ${s.say}${s.route ? `  ${s.route}` : ""}${s.stopped ? `\n      stops here: ${s.stopped}${s.offers?.length ? `\n      there is: ${s.offers.map((o) => `“${o}”`).join(", ")}` : ""}` : s.missed ? "  (not reached)" : ""}${s.steady || s.stopped ? "" : "\n      came out differently the second time: something in it moves, or the demo data isn't put back"}${s.nothing ? "\n      looks the same as the step before: check that it did something" : ""}${(s.asked ?? []).map((a) => `\n      asked “${a}”, answered OK`).join("")}${s.image ? `\n      ${join(repo, JOURNEYS_DIR, s.image)}` : ""}`);
    for (const a of j.asks) out.push(`  To put right: ${a}`);
  }
  if (v.run?.sent.length) out.push("", `Stopped on the way out: ${v.run.sent.join(", ")}. What needs it won't work in the pictures.`);
  if (v.run?.unwalked.length) out.push("", `No journey reaches: ${v.run.unwalked.join(", ")}`);
  if (v.journeys.some((j) => j.ran && j.state === "open")) out.push("", "A person says whether each is right on the page: cis serve, then Journeys.");
  return out.join("\n").trimStart();
}
