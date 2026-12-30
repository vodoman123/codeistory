/**
 * Screens a change alters, who asked for each, and what a person said about it.
 *
 * The pictures are the last `cis before-after` run's. An answer is a file in reqs/agreed/, like an agreement to words,
 * and holds for exactly the picture that was on the page: when the screen comes out differently, it's asked again.
 * The file has the picture's fingerprint, not the picture, which can show data that doesn't belong in a repo.
 *
 * "Asked for" is worked out, never guessed: a requirement that covers the screen, and whose words this branch changed.
 */

import { journeysRun } from "./journeyrun.ts";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { loadScreenAnswers, recordScreen, type Answered, type Ask, type ScreenAnswer } from "./agreed.ts";
import { appFiles, byData, leftOut, OUT_DIR, what, type BeforeAfter, type Compared, type Verdict } from "./beforeafter.ts";
import { changeRange } from "./card.ts";
import * as gitlog from "./gitlog.ts";
import { coverage, reqAt, reqsEdited } from "./reqs.ts";
import { baseOf } from "./basetests.ts";
import { STATE, loadConfig } from "./shots.ts";
import { UserError, type DB } from "./store.ts";

export interface ScreenItem {
  screen: string;
  called: string | null; // "the client's page", when the repo says what people call it
  route: string; // the screen, whatever state or step this is
  subject: string; // "web /cart": what the answer is about
  verdict: Verdict;
  what: string; // "4.1% of it changed"
  gone: string[]; // what it said before and doesn't now
  came: string[];
  dataOnly: boolean; // looks as it did before with the demo data as it was
  dataCame: string[]; // what it says only with the new demo data
  before: string | null; // file names in .codeistory/before-after
  after: string | null;
  box: { x: number; y: number; width: number; height: number } | null; // where it changed
  web: boolean; // a browser's picture, a point to a pixel
  picture: string | null; // both sides in one, around the change
  print: string | null; // of the new picture; null when the screen was removed
  asked: string[]; // requirements that cover it, whose words changed here
  why: string; // who asked, or why nobody did
  state: "open" | "agreed" | "sent back";
  by: string | null;
  at: string | null;
  note: string | null; // what was said when it was sent back
  asks: string[]; // asked of it before, and nobody has said it's done
}
export interface Screens {
  /** ready: of the code as it is. stale: it changed since. none: not taken for this branch. unset: no way to run the app is known. */
  state: "ready" | "stale" | "none" | "unset";
  why: string;
  items: ScreenItem[]; // what changed: nobody asked first, then what still needs an answer
  unread: { screen: string; called: string | null; what: string }[]; // couldn't be compared
  same: string[];
  journeys: JourneyChange[]; // what people do from start to finish, clicked through before and after
  refused: { subject: string; note: string }[]; // asked for, and it still looks as it did then, whether or not this change touches it
  leftOut: string; // which of those have a part that moves by itself, and wasn't compared
  only: string[] | null; // when just some screens were asked for
  opened: boolean;
  notes: string[];
  at: string | null;
  touched: number; // app files this branch changes
}

export interface JourneyChange {
  name: string;
  stops: { say: string; why: string; now: boolean } | null; // where it can't go on; now: it could before
  steps: { n: number; say: string; how: "same" | "changed" | "new" | "removed" | "stops" | "missed" | "unread"; what: string; before: string | null; after: string | null; print: string | null; subject: string; whole: boolean; under: string | null; gone: string[]; came: string[]; box: Compared["box"]; span?: Compared["span"] }[]; // under: the screen (or earlier step) where the same difference is answered
}

export type Covers = { id: string; title: string; flows: { name: string; app?: string | null }[]; changed: boolean; here?: boolean; planned: string[] | null };
/** Who asked for something: a requirement this change rewords, or, for something new, one agreed before that hadn't been built. */
export function askers(covering: Covers[], isNew: boolean, names: string[]): Covers[] {
  // one reworded here comes before one whose words were already waiting for someone
  // one agreed before, that nothing carried out until now, may need something on a screen that was there
  const firstBuilt = (r: Covers) => !!r.planned && !r.planned.length && r.flows.some((f) => names.includes(f.name));
  return covering.filter((r) => r.changed || firstBuilt(r) || (isNew && !!r.planned && (!r.planned.length || r.planned.some((n) => names.includes(n))))).sort((a, b) => Number(!!b.here) - Number(!!a.here));
}
/** That, in words. */
export const partOf = (asked: Covers[]) => `${asked.some((r) => r.changed) ? "Part of" : "Built for"} ${asked.map((r) => `${r.id} ${r.title}`).join(", ")}`;

/** Requirements by the screens they cover, and whether this branch changed their words. */
export function coversOf(repo: string, reqs: { id: string; title: string; status: string; file: string; unagreed: string[]; flows: { name: string }[]; flowsMissing?: string[] }[]): { covers: Covers[]; edited: Set<string> } {
  const base = baseOf(repo);
  const files = reqsEdited(repo, base);
  const edited = new Set(reqs.filter((r) => files?.has(r.file) && wordsChanged(repo, r.file)).map((r) => r.id));
  const covers = reqs
    .filter((r) => r.status !== "rejected" && r.status !== "inferred") // a draft nobody confirmed asks for nothing
    .map((r) => ({ id: r.id, title: r.title, flows: [...r.flows, ...(r.flowsMissing ?? []).map((name) => ({ name }))], changed: r.unagreed.length > 0 || r.status === "changed" || r.status === "proposed" || edited.has(r.id), here: edited.has(r.id), planned: files?.has(r.file) ? (reqAt(repo, base.sha, r.file)?.flows ?? null) : [...r.flows.map((f) => f.name), ...(r.flowsMissing ?? [])] }));
  return { covers, edited };
}
function wordsChanged(repo: string, file: string): boolean {
  const old = gitlog.showFile(repo, baseOf(repo).sha, file);
  if (old === null) return true;
  // the front matter's status and dates aren't words anyone agrees to
  const words = (t: string) => `${/^title:.*$/m.exec(t)?.[0] ?? ""}\n${t.replace(/^---\n[\s\S]*?\n---\n/, "").replace(/^## (?:Left open|Decided) *\n[\s\S]*?(?=^## |$(?![\s\S]))/gm, "").split("\n").filter((l) => !/^\s+- (verify|at|tests):/.test(l)).join("\n")}`.replace(/\s+/g, " ").trim();
  try {
    return words(old) !== words(readFileSync(join(repo, file), "utf8"));
  } catch {
    return true;
  }
}

function load(repo: string): BeforeAfter | null {
  try {
    return JSON.parse(readFileSync(join(repo, OUT_DIR, "result.json"), "utf8")) as BeforeAfter;
  } catch {
    return null;
  }
}

type Called = (screen: string) => string | null;
/** The names people gave screens in codeistory.shots.json. */
export function namesOfScreens(repo: string): Called {
  try {
    const cfg = loadConfig(repo);
    return (screen) => {
      const [route, state] = screen.split(STATE);
      const name = cfg?.screens?.[route]?.name?.trim();
      return name ? name + (state ? `, ${state}` : "") : null;
    };
  } catch {
    return () => null; // a config that can't be read says nothing
  }
}
export function screensOf(repo: string, reqs: Covers[]): Screens {
  const none: Screens = { state: "none", why: "", items: [], unread: [], same: [], journeys: [], refused: [], leftOut: "", only: null, opened: true, notes: [], at: null, touched: 0 };
  let how;
  const called = namesOfScreens(repo);
  try {
    how = loadConfig(repo)?.compare;
  } catch {} // a config that can't be read says nothing
  const res = load(repo);
  let base: string;
  try {
    base = changeRange(repo).base;
  } catch {
    return { ...none, why: "The repository has no commits yet." };
  }
  const now = appFiles(repo, base);
  none.touched = Object.keys(now).length;
  if (!res || !res.files || !res.taken) {
    if (!how?.start && !how?.run) return { ...none, state: "unset", why: 'codeistory.shots.json doesn\'t say how to run the app ("compare").' };
    return { ...none, why: res ? "The pictures here are of another range of commits." : "No pictures of this change yet." };
  }
  const moved = [...new Set([...Object.keys(now), ...Object.keys(res.files)])].find((p) => now[p] !== res.files![p]);
  if (res.base !== base && moved) return { ...none, why: "The pictures here are of an earlier change." };
  const answers = loadScreenAnswers(repo);
  const under = answeredElsewhere(res.screens);
  // a step that's new is part of a journey nobody has agreed to yet: it's asked about there, whole
  const ran = journeysRun(repo);
  const whole = (s: Compared) => !!s.step && s.verdict === "new" && ran.has(s.step.journey);
  const seen = res.screens.filter((s) => !s.step);
  const items = res.screens
    .filter((s) => !under.has(s.screen) && !whole(s) && !(s.step?.stopped || s.step?.missed))
    .filter((s) => s.verdict === "changed" || s.verdict === "new" || s.verdict === "removed")
    .map((s) => itemOf(res, s, reqs, answers, called));
  const rank = (i: ScreenItem) => (i.state === "open" ? 0 : 4) + (i.dataOnly ? 2 : 0) + (i.asked.length ? 1 : 0);
  return {
    state: moved ? "stale" : "ready",
    why: moved ? `Taken before ${moved} changed.` : "",
    items: items.sort((a, b) => rank(a) - rank(b)),
    journeys: journeysIn(res, under, called, whole),
    unread: seen.filter((s) => s.verdict === "couldn't compare").map((s) => ({ screen: s.screen, called: called(s.screen), what: what(s) })),
    same: seen.filter((s) => s.verdict === "same").map((s) => called(s.screen) ?? s.screen),
    refused: [...answers].flatMap(([subject, a]) => a.asks.filter((x) => !putRight(res, subject, x)).map((x) => ({ subject, note: x.note }))),
    leftOut: leftOut(seen.filter((s) => s.verdict === "same" && s.moves).map((s) => called(s.screen) ?? s.screen)),
    only: res.only ?? null,
    opened: res.opened,
    notes: res.notes,
    at: res.taken,
    touched: none.touched,
  };
}

/**
 * A page that changed looks different when it's opened and at each step that comes by it. It's answered once: at the
 * screen, or at the first step where it shows.
 */
function answeredElsewhere(all: Compared[]): Map<string, string> {
  const out = new Map<string, string>();
  const lines = (s: Compared) => [...(s.gone ?? []).map((l) => `-${l}`), ...(s.came ?? []).map((l) => `+${l}`)];
  const steps = all.filter((s) => s.step && !s.step.stopped && !s.step.missed).sort((a, b) => a.step!.journey.localeCompare(b.step!.journey) || a.step!.n - b.step!.n);
  const open = all.filter((s) => !s.step);
  for (const s of steps) {
    const at = (x: Compared) => (x.step ? x.step.route : x.screen.split(STATE)[0]);
    const same = [...open, ...steps.slice(0, steps.indexOf(s))].find((x) => {
      if (out.has(x.screen) || x.verdict !== s.verdict || at(x) !== s.step!.route) return false;
      if (x.print === s.print) return true;
      const [mine, its] = [lines(s), new Set(lines(x))];
      return s.verdict === "changed" && (mine.length ? mine.every((l) => its.has(l)) : !its.size);
    });
    if (same && (s.verdict === "changed" || s.verdict === "new")) out.set(s.screen, same.screen);
  }
  return out;
}

function journeysIn(res: BeforeAfter, under: Map<string, string>, called: Called, whole: (s: Compared) => boolean): JourneyChange[] {
  const steps = res.screens.filter((s) => s.step);
  return [...new Set(steps.map((s) => s.step!.journey))].sort().map((name) => {
    const mine = steps.filter((s) => s.step!.journey === name).sort((a, b) => a.step!.n - b.step!.n);
    const stop = mine.find((s) => s.step!.stopped);
    return {
      name,
      stops: stop ? { say: stop.step!.say, why: stop.step!.stopped!, now: stop.step!.before === "done" } : null,
      steps: mine.map((s) => ({
        n: s.step!.n,
        say: s.step!.say,
        how: s.step!.stopped ? "stops" : s.step!.missed ? "missed" : s.verdict === "couldn't compare" ? "unread" : s.verdict,
        what: what(s),
        before: s.before && basename(s.before),
        after: s.after && basename(s.after),
        print: s.print ?? null,
        subject: res.app ? `${res.app} ${s.screen}` : s.screen,
        whole: whole(s),
        under: under.has(s.screen) ? (called(under.get(s.screen)!) ?? under.get(s.screen)!) : null,
        gone: s.gone ?? [],
        came: s.came ?? [],
        box: s.box,
        ...(s.span ? { span: s.span } : {}),
      })),
    };
  });
}

/** Whether a refused screen was looked at here, and comes out as something else. */
function putRight(res: BeforeAfter, subject: string, a: Ask): boolean {
  if (subject.startsWith("journey ")) return false; // a person says so, on the journey's own page
  const s = res.screens.find((x) => (res.app ? `${res.app} ${x.screen}` : x.screen) === subject);
  if (!s) return !res.only; // gone from the app; when only some were asked for, it wasn't looked at
  return s.verdict === "removed" ? a.seen !== null : !!s.print && s.verdict !== "couldn't compare" && a.seen !== s.print && a.seen !== s.like;
}

function itemOf(res: BeforeAfter, s: Compared, reqs: Covers[], answers: Map<string, Answered<ScreenAnswer>>, called: Called): ScreenItem {
  const d = byData(s);
  const subject = res.app ? `${res.app} ${s.screen}` : s.screen;
  const flow = `screen ${s.step ? (s.step.route ?? s.screen) : s.screen.split(STATE)[0]}`; // a requirement names the screen, not each state of it
  const covering = reqs.filter((r) => r.flows.some((f) => f.name === flow));
  const asked = askers(covering, s.verdict === "new", [flow]);
  const print = s.verdict === "removed" ? null : (s.print ?? null);
  const { last: a, asks } = answers.get(subject) ?? { last: null, asks: [] };
  // the same picture, or one that differs only in what moves by itself
  const holds = !!a && (a.after === print || (a.after !== null && a.after === s.like));
  return {
    screen: s.screen,
    called: called(s.screen),
    route: flow.slice("screen ".length),
    subject,
    verdict: s.verdict,
    what: what(s),
    gone: d.only ? [] : d.gone,
    came: d.only ? [] : d.came,
    dataOnly: d.only,
    dataCame: d.only ? [] : d.data,
    before: s.before && basename(s.before),
    after: s.verdict === "removed" ? null : s.after && basename(s.after),
    box: s.verdict === "changed" ? s.box : null,
    web: !!s.web,
    picture: s.picture && basename(s.picture),
    print,
    asked: asked.map((r) => r.id),
    why: asked.length
      ? partOf(asked)
      : covering.length
        ? `${covering.map((r) => r.id).join(", ")} cover${covering.length === 1 ? "s" : ""} this screen, and ${covering.length === 1 ? "its" : "their"} words didn't change`
        : res.opened
          ? "No requirement covers this screen"
          : `No requirement names "${flow}", so there's no telling who asked`,
    state: holds ? a!.decision : "open",
    by: holds ? a!.by : null,
    at: holds ? a!.at : null,
    note: holds && a!.decision === "sent back" ? (a!.note ?? null) : null,
    asks: asks.map((x) => x.note).filter((n) => !holds || a!.decision === "agreed" || n !== a!.note),
  };
}

/** What a person says about one screen, as it was on the page (`print`). */
export function decideScreen(repo: string, db: DB, b: { subject: string; print: string | null; decision: string; note?: string; met?: string[] }): ScreenItem {
  if (b.decision !== "agreed" && b.decision !== "sent back") throw new UserError("decision is agreed or sent back");
  const note = (b.note ?? "").trim();
  if (b.decision === "sent back" && !note) throw new UserError("say what's wrong: it's the agent's next instruction");
  const read = () => gitlog.oneLook(() => screensOf(repo, coversOf(repo, coverage(repo, db).reqs.map((r) => ({ ...r, file: r.path, flows: r.flowsFound }))).covers));
  const s = read();
  if (s.state !== "ready") throw new UserError(`${s.why} Take the pictures again first.`);
  const item = s.items.find((x) => x.subject === b.subject);
  if (!item || item.print !== (b.print ?? null)) throw new UserError("This screen changed since you opened the page: reload it and look again.");
  recordScreen(repo, { subject: item.subject, for: item.asked, before: item.before ? (load(repo)!.screens.find((x) => x.screen === item.screen)?.printBefore ?? null) : null, after: item.print, decision: b.decision, ...(note ? { note } : {}), ...((b.decision === "agreed" && (item.asks.length || item.note)) || b.met?.length ? { met: (b.met ?? []).filter((n) => item.asks.includes(n)) } : {}) }, item.after ? join(repo, OUT_DIR, item.after) : null);
  return read().items.find((x) => x.subject === b.subject)!;
}

