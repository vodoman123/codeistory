/**
 * The code behind a change, for whoever wants to see it: which changed lines each rule's screens and endpoints run, and
 * which ones no rule's do. Every changed line is in at least one place, so the page never leaves out part of a change.
 *
 * What runs is read from calls, the components a screen is made of, and functions handed on by name. A file's lines
 * outside any function (imports, constants) go with whoever runs something that changed in that file, or, when nobody
 * does, with whoever runs anything in it.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadLinks } from "./e2e.ts";
import * as gitlog from "./gitlog.ts";
import { isTestPath } from "./parse.ts";
import { codeHash, flowInfo, matchFlows, REQS_DIR, type FlowRef, type Req } from "./reqs.ts";
import type * as views from "./views.ts";
import type { DB } from "./store.ts";
import { bodyOf } from "./testbody.ts";

export interface Line {
  op: "=" | "+" | "-";
  t: string;
  old: number | null;
  now: number | null;
}
interface FileDiff {
  path: string;
  gone: boolean;
  unread: string | null; // why its lines aren't shown
  hunks: Line[][];
}
/** Some of a file's changed parts, and whose they also are. */
export interface CodeAt {
  path: string;
  plus: number;
  minus: number;
  parts: number[]; // which of the file's changed parts, by place
  test: boolean;
  also: string[]; // other requirements here that run it too
}
export interface CodeOf {
  key: string; // the changes this was read from: the parts are counted in them
  reqs: Record<string, CodeAt[]>;
  screens: Record<string, CodeAt[]>; // for the ones nobody asked for, by subject
  rest: (CodeAt & { why: string })[]; // what none of the requirements here run
}

/** Files every project has and no rule is about: how it's installed, built, run and tried. */
const SETUP = /(^|\/)(package\.json|tsconfig[\w.-]*\.json|[\w.-]+\.config\.\w+|codeistory\.\w+\.json|\.gitignore|\.env\.example|(seed|seeds)(\.\w+|\/.+))$/;
export const SETUP_WHY = "How the project is set up, run or tried.";
const LOCK = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|uv\.lock|Podfile\.lock|Package\.resolved|gradle\.lockfile)$/;
const OURS = new RegExp(`^(${REQS_DIR}/|\\.codeistory/)`); // the words are on the page as words
const A_TEST = /^\s*(?:it|test)(?:\.\w+)?\s*\(|^\s*(?:async )?def test_|\bfunc test\w*\s*\(|^\s*(?:@Test\b.*)?fun [`\w]/; // a line that starts a test
const MOST = 1500; // changed lines of one file

/** Every changed file but the requirements, committed or not, with its changed parts. */
export function diffs(repo: string, base: string): FileDiff[] {
  const text = gitlog.git(repo, ["-c", "core.quotePath=false", "diff", "-U3", "--no-renames", "--no-color", "--no-ext-diff", base], false);
  const out: FileDiff[] = [];
  let f: FileDiff | null = null;
  let [old, now] = [0, 0];
  let hunk: Line[] | null = null;
  for (const l of text.split("\n")) {
    if (l.startsWith("diff --git ")) {
      // with --no-renames both names are the same: "a/<path> b/<path>"
      const both = l.slice("diff --git ".length);
      f = { path: both.slice(2, (both.length - 1) / 2), gone: false, unread: null, hunks: [] };
      out.push(f);
      hunk = null;
    } else if (!f) continue;
    else if (!hunk && l.startsWith("deleted file")) f.gone = true;
    else if (!hunk && l.startsWith("Binary files")) f.unread = "It isn't text.";
    else if (l.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l)!;
      [old, now] = [Number(m[1]), Number(m[2])];
      f.hunks.push((hunk = []));
    } else if (hunk && /^[ +-]/.test(l)) {
      const op = l[0] === " " ? "=" : (l[0] as "+" | "-");
      hunk.push({ op, t: l.slice(1), old: op === "+" ? null : old++, now: op === "-" ? null : now++ });
    }
  }
  for (const path of gitlog.untrackedFiles(repo)) {
    let text = "";
    try {
      text = readFileSync(join(repo, path), "utf8");
    } catch {
      continue;
    }
    const lines = text.replace(/\n$/, "").split("\n");
    out.push(text.includes("\0") ? { path, gone: false, unread: "It isn't text.", hunks: [] } : { path, gone: false, unread: null, hunks: [lines.map((t, i) => ({ op: "+" as const, t, old: null, now: i + 1 }))] });
  }
  for (const x of out) {
    x.hunks = x.hunks.flatMap(apart);
    if (LOCK.test(x.path)) Object.assign(x, { unread: "It's written by a package manager.", hunks: [] });
    else if (x.hunks.flat().filter((l) => l.op !== "=").length > MOST) Object.assign(x, { unread: `More than ${MOST} lines changed.`, hunks: [] });
  }
  return out.filter((x) => !OURS.test(x.path)).sort((a, b) => a.path.localeCompare(b.path));
}
/** A changed part each for lines that aren't next to one another, with what's around them: two functions side by side can be two rules'. */
function apart(h: Line[]): Line[][] {
  const out: Line[][] = [];
  for (let i = 0; i < h.length; i++) {
    if (h[i].op === "=") continue;
    let end = i;
    // a blank line or a lone bracket between two changes doesn't part them, but something new at the left edge does
    for (let j = i + 1; j < h.length && (h[j].op !== "=" || !/[\w$]/.test(h[j].t)) && !(!h[j - 1].t.trim() && /^[^\s)\]}]/.test(h[j].t)); j++) if (h[j].op !== "=") end = j;
    let [from, to] = [i, end];
    while (from > 0 && i - from < 3 && h[from - 1].op === "=") from--;
    while (to < h.length - 1 && to - end < 3 && h[to + 1].op === "=") to++;
    out.push(h.slice(from, to + 1));
    i = end;
  }
  return out;
}
const keyOf = (ds: FileDiff[]) => createHash("sha1").update(JSON.stringify(ds)).digest("hex").slice(0, 16);

/** One file's changed parts, for the page to show when it's asked. Null when the code changed since the page was drawn. */
export function partsOf(repo: string, base: string, key: string, path: string): { unread: string | null; parts: Line[][] } | null {
  const all = diffs(repo, base);
  const f = all.find((x) => x.path === path);
  return keyOf(all) === key && f ? { unread: f.unread, parts: f.hunks } : null;
}

type Flow = FlowRef & { entry: views.EntryRow };
/** What some flows run: the lines of each function, by file. */
function runs(repo: string, db: DB, flows: Flow[], files: Map<string, string[]>): Map<string, [number, number][]> {
  const { links, facts } = loadLinks(repo, db);
  const lines = (p: string) => {
    if (!files.has(p)) {
      try {
        files.set(p, readFileSync(join(repo, p), "utf8").split("\n"));
      } catch {
        files.set(p, []);
      }
    }
    return files.get(p)!;
  };
  const out = new Map<string, [number, number][]>();
  const seen = new Set<string>();
  const queue: { path: string; start: number; end: number }[] = flows.flatMap((f) => [...(flowInfo(repo, db, f.entry, files, 7)?.fns ?? []), ...(f.entry.span ? [{ path: f.path, start: f.entry.span[0], end: f.entry.span[1] }] : [])]);
  while (queue.length) {
    const { path, start, end } = queue.pop()!;
    if (seen.has(`${path}:${start}`)) continue;
    seen.add(`${path}:${start}`);
    out.set(path, [...(out.get(path) ?? []), [start, end]]);
    const ff = facts.get(path);
    if (!ff) continue;
    const names = new Set(ff.functions.filter((x) => x.start >= start && x.end <= end).flatMap((x) => x.calls));
    // handed on by name, `rows.filter(isOpen)`: this file's own functions and what it imports
    const known = new Set([...ff.functions.map((x) => x.short), ...ff.bindings.map((b) => b.name)]);
    for (const m of lines(path).slice(start - 1, end).join("\n").matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*(?![\w$]|\s*:)/g)) if (known.has(m[0])) names.add(m[0]);
    for (const n of names) for (const e of links.resolve(path, n)) if (!isTestPath(e.path)) queue.push({ path: e.path, start: e.fn.start, end: e.fn.end });
  }
  return out;
}

export interface Behind {
  id: string;
  title: string;
  shown: boolean; // it has a place on the page
  req: Pick<Req, "app" | "flows">;
  tests: { path: string; start: number; end: number }[]; // those that prove it
}
/** Kept until the code or what's on the page changes: the page is drawn anew after each answer. */
const kept = new Map<string, CodeOf>();
export function codeOf(repo: string, db: DB, base: string, reqs: Behind[], flows: Flow[], loose: { subject: string; flow: string }[]): CodeOf {
  const all = diffs(repo, base);
  const key = createHash("sha1").update(JSON.stringify([repo, keyOf(all), codeHash(db), reqs.map((r) => [r.id, r.title, r.shown, r.req.app, r.req.flows, r.tests]), loose])).digest("hex");
  if (!kept.has(key)) {
    if (kept.size > 20) kept.clear();
    kept.set(key, look(repo, db, all, reqs, flows, loose));
  }
  return kept.get(key)!;
}
function look(repo: string, db: DB, all: FileDiff[], reqs: Behind[], flows: Flow[], loose: { subject: string; flow: string }[]): CodeOf {
  const out: CodeOf = { key: keyOf(all), reqs: {}, screens: {}, rest: [] };
  if (!all.length) return out;
  const files = new Map<string, string[]>();
  /** Where each changed part of a file is now: a line that's gone was where the next one is. */
  const placesOf = (f: FileDiff): number[][] =>
    f.hunks.map((h) => {
      let at = h.find((l) => l.now !== null)?.now ?? 1;
      return h.flatMap((l) => {
        const n = l.now ?? at;
        if (l.now !== null) at = l.now + 1;
        return l.op === "=" ? [] : [n];
      });
    });
  const places = new Map(all.map((f) => [f.path, placesOf(f)]));
  const inside = (n: number, has: [number, number][]) => has.some(([a, b]) => n >= a && n <= b);
  /** The changed parts of a file that these lines take in. */
  const within = (f: FileDiff, has: [number, number][] | undefined): number[] => (has ? places.get(f.path)!.flatMap((ns, i) => (ns.some((n) => inside(n, has)) ? [i] : [])) : []);
  /** Those outside any function; in a test file, outside any test: what its tests share. */
  const outside = (f: FileDiff): number[] => {
    if (isTestPath(f.path)) {
      const text = f.gone ? "" : readFileSync(join(repo, f.path), "utf8");
      const tests = text.split("\n").flatMap((l, i): [number, number][] => (A_TEST.test(l) ? [[i + 1, i + (bodyOf(text, i + 1, f.path) ?? " ").split("\n").length]] : []));
      return places.get(f.path)!.flatMap((ns, i) => (ns.some((n) => inside(n, tests)) ? [] : [i]));
    }
    const fns = (loadLinks(repo, db).facts.get(f.path)?.functions ?? []).map((x): [number, number] => [x.start, x.end]);
    return fns.length ? places.get(f.path)!.flatMap((ns, i) => (ns.some((n) => inside(n, fns)) ? [] : [i])) : [];
  };
  const part = (f: FileDiff, parts: number[], also: string[] = []): CodeAt => {
    const ls = parts.flatMap((i) => f.hunks[i]);
    return { path: f.path, plus: ls.filter((l) => l.op === "+").length, minus: ls.filter((l) => l.op === "-").length, parts, test: isTestPath(f.path), also };
  };
  const whose = reqs.map((r) => {
    const run = runs(repo, db, matchFlows(r.req as Req, flows).found, files);
    const mine = new Map<string, number[]>();
    for (const f of all) {
      const parts = isTestPath(f.path) ? within(f, r.tests.filter((t) => t.path === f.path).map((t): [number, number] => [t.start, t.end])) : within(f, run.get(f.path));
      if (parts.length) mine.set(f.path, parts);
    }
    return { r, mine, run };
  });
  for (const f of all) {
    const loose = outside(f);
    if (!loose.length) continue;
    const here = whose.filter((o) => o.mine.has(f.path));
    for (const o of here.length || isTestPath(f.path) ? here : whose.filter((x) => x.run.has(f.path))) o.mine.set(f.path, [...new Set([...(o.mine.get(f.path) ?? []), ...loose])].sort((a, b) => a - b));
  }
  for (const { r, mine } of whose) {
    if (!r.shown) continue;
    const at = all.filter((f) => mine.has(f.path)).flatMap((f) => {
      const others = (i: number) => (isTestPath(f.path) ? [] : whose.filter((o) => o.r !== r && o.r.shown && o.mine.get(f.path)?.includes(i)).map((o) => o.r.id));
      const [own, shared] = [mine.get(f.path)!.filter((i) => !others(i).length), mine.get(f.path)!.filter((i) => others(i).length)];
      return [...(own.length ? [part(f, own)] : []), ...(shared.length ? [part(f, shared, [...new Set(shared.flatMap(others))])] : [])];
    });
    // its own first, then its tests, then what it shares
    if (at.length) out.reqs[r.id] = at.sort((a, b) => Number(a.also.length > 0) - Number(b.also.length > 0) || Number(a.test) - Number(b.test));
  }
  for (const s of loose) {
    const run = runs(repo, db, flows.filter((f) => f.name === s.flow), files);
    const at = all.filter((f) => !isTestPath(f.path)).map((f) => part(f, within(f, run.get(f.path)))).filter((x) => x.parts.length);
    if (at.length) out.screens[s.subject] = at;
  }
  for (const f of all) {
    const taken = new Set([...Object.values(out.reqs), ...Object.values(out.screens)].flat().filter((x) => x.path === f.path).flatMap((x) => x.parts));
    const left = f.hunks.map((_, i) => i).filter((i) => !taken.has(i));
    if (!left.length && f.hunks.length) continue;
    const others = whose.filter((o) => !o.r.shown && o.mine.get(f.path)?.some((i) => left.includes(i))).map((o) => o.r);
    const why = f.unread && !f.hunks.length ? f.unread : others.length ? `Part of ${others.slice(0, 3).map((o) => `${o.id} ${o.title}`).join(", ")}${others.length > 3 ? ` and ${others.length - 3} more` : ""}, whose words didn't change.` : SETUP.test(f.path) ? SETUP_WHY : f.gone ? "This file is gone." : isTestPath(f.path) ? "A test, or something tests use, that no rule here names." : "";
    out.rest.push({ ...part(f, left), why });
  }
  out.rest.sort((a, b) => Number(a.test) - Number(b.test));
  return out;
}
