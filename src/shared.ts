/**
 * Where two features of a change meet in the code: both changed how the same function works, for different rules. Each
 * was agreed to and tried as it was then; what happens when both apply is often nobody's decision. Git says nothing
 * when their lines don't touch. A side is what a merge brought in, or a commit that changes a requirement's words and
 * code together; its rules are the ones it rewords. A side that rewords none is left out, as nothing says whose it is.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { differing, wordsOf } from "./agreed.ts";
import * as gitlog from "./gitlog.ts";
import { reachedBy } from "./meet.ts";
import { codeHash, flowInfo, flowsOfRepo, REQS_DIR, reqAt } from "./reqs.ts";
import type { DB } from "./store.ts";

export interface Shared {
  names: [string, string]; // what each side was asked for
  sides: [SharedSide, SharedSide];
  // what both changed, the flows that go through it, and whether a test written since reaches it (null: can't be told)
  fns: { name: string; at: string; flows: string[]; tried: boolean | null }[];
  tests: { path: string; name: string }[]; // the tests written since, by what they're called
  since: string[] | null; // test files with lines written once both were in; null: they were built one on the other
}
/** The requirements a side rewords, the most reworded first. */
export type SharedSide = { id: string; criteria: string[] }[];
interface Piece {
  commits: Set<string>;
  from: string;
  to: string;
  order: number;
  merged: boolean;
}
interface Side {
  commits: Set<string>;
  reqs: Map<string, string[]>;
  from: string;
  to: string;
  order: number; // when it came in
  merged: boolean;
  merge?: string; // the merge that brought it in
  pieces: Piece[]; // a branch merged again, or work that goes on with its rules, adds one
}

const MOST_COMMITS = 200;
const A_TEST = /\b(?:it|test)(?:\.\w+)?\s*\(|\bdef test_|\bfunc test|@Test\b/; // a line that starts a test
const readLines = (repo: string, p: string) => (existsSync(join(repo, p)) ? readFileSync(join(repo, p), "utf8").split("\n") : []);
const lines = (s: string) => s.split("\n").filter(Boolean);

/** What the requirements say differently between two commits, by requirement. */
function reworded(repo: string, from: string, to: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const files = lines(gitlog.git(repo, ["-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", from, to, "--", REQS_DIR], false)).filter((f) => /\/R-\d+[^/]*\.md$/.test(f));
  for (const f of files) {
    const [was, now] = [reqAt(repo, from, f), reqAt(repo, to, f)];
    const ids = now ? differing(was ? wordsOf(was) : {}, wordsOf(now)) : [];
    if (now && ids.length) out.set(now.id, ids);
  }
  return out;
}

function sidesOf(repo: string, base: string): { sides: Side[]; line: string[] } {
  const line = lines(gitlog.git(repo, ["rev-list", "--first-parent", "--reverse", "--parents", `${base}..HEAD`], false)).map((l) => l.split(" "));
  if (line.length > MOST_COMMITS) return { sides: [], line: [] };
  const sides: Side[] = [];
  const join = (given: Omit<Side, "pieces">, same: (a: Side) => boolean) => {
    const { commits, from, to, order, merged } = given;
    const s: Side = { ...given, commits: new Set(commits), pieces: [{ commits, from, to, order, merged }] };
    const old = sides.find(same);
    if (!old) return void sides.push(s);
    old.pieces.push(...s.pieces);
    for (const c of s.commits) old.commits.add(c);
    for (const [id, ids] of s.reqs) old.reqs.set(id, [...new Set([...(old.reqs.get(id) ?? []), ...ids])]);
    Object.assign(old, { to: s.to, order: s.order });
  };
  // what's written on this branch itself, up to a merge, is one side unless its commits say otherwise
  const own = line.filter((l) => l.length === 2);
  const apart = own.map(([sha, parent]) => ({ sha, parent, reqs: reworded(repo, parent, sha), code: lines(gitlog.git(repo, ["diff", "--name-only", "--no-renames", parent, sha], false)).some((f) => !f.startsWith(`${REQS_DIR}/`)) }));
  const place = new Map(line.map((l, i) => [l[0], i]));
  // a commit that brings words and code together is a feature of its own; if any brings only one of the two, they can't be told apart
  const each = apart.length > 1 && apart.every((c) => c.reqs.size && c.code);
  if (each) for (const c of apart) join({ commits: new Set([c.sha]), reqs: c.reqs, from: c.parent, to: c.sha, order: place.get(c.sha)!, merged: false }, (o) => !o.merged && [...c.reqs.keys()].some((id) => o.reqs.has(id)));
  else if (apart.length) {
    const reqs = new Map<string, string[]>();
    for (const c of apart) for (const [id, ids] of c.reqs) reqs.set(id, [...new Set([...(reqs.get(id) ?? []), ...ids])]);
    // written after a merge, it may be what puts the two together: not a side then
    const firstMerge = line.findIndex((l) => l.length > 2);
    const mine = apart.filter((c) => firstMerge < 0 || place.get(c.sha)! < firstMerge);
    if (mine.length) join({ commits: new Set(mine.map((c) => c.sha)), reqs: firstMerge < 0 ? reqs : new Map([...reqs].filter(([id]) => mine.some((c) => c.reqs.has(id)))), from: mine[0].parent, to: mine.at(-1)!.sha, order: place.get(mine.at(-1)!.sha)!, merged: true }, () => false);
  }
  for (const [sha, first, ...others] of line.filter((l) => l.length > 2)) for (const p of others) {
    const from = gitlog.mergeBase(repo, first, p);
    // the main branch brought up to date isn't a feature of this one
    const commits = lines(gitlog.git(repo, ["rev-list", p, `^${first}`, `^${base}`], false));
    if (!from || !commits.length) continue;
    const s = { commits: new Set(commits), reqs: reworded(repo, from, p), from, to: p, order: place.get(sha)!, merged: true, merge: sha };
    // the same branch merged again: it goes on with the same rules
    join(s, (o) => o.merged && [...s.reqs].some(([id, ids]) => ids.some((k) => o.reqs.get(id)?.includes(k))));
  }
  return { sides: sides.filter((s) => s.reqs.size), line: line.map((l) => l[0]) };
}

/** Kept until the code changes or something is committed: the page is drawn anew after each answer. */
const kept = new Map<string, Shared[]>();
export function sharedCode(repo: string, db: DB, base: string): Shared[] {
  const key = [repo, base, gitlog.head(repo), codeHash(db)].join("\t");
  if (!kept.has(key)) {
    if (kept.size > 20) kept.clear();
    kept.set(key, look(repo, db, base));
  }
  return kept.get(key)!;
}
function look(repo: string, db: DB, base: string): Shared[] {
  const { sides, line } = sidesOf(repo, base);
  if (sides.length < 2) return [];
  const touched = sides.map((s) => new Set(lines(gitlog.git(repo, ["-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", s.from, s.to], false))));
  const tests = new Set((db.prepare("SELECT path FROM files WHERE is_test = 1").all() as { path: string }[]).map((r) => r.path));
  const both = [...new Set(touched.flatMap((t) => [...t]))].filter((f) => !tests.has(f) && touched.filter((t) => t.has(f)).length > 1);
  /** Which commit wrote each line, as the file is now; the ones from before this change are left out. */
  const blame = (f: string) => gitlog.git(repo, ["blame", "-s", "-l", `^${base}`, "--", f], false).split("\n").map((l) => (l.startsWith("^") ? "" : l.slice(0, 40)));
  const found: { name: string; path: string; start: number; end: number; by: Side[] }[] = [];
  for (const path of both) {
    const fns = db.prepare("SELECT name, short, start, end FROM functions WHERE path = ?").all(path) as { name: string; short: string; start: number; end: number }[];
    if (!fns.length) continue;
    const wrote = blame(path);
    const here = fns.flatMap((f) => {
      const who = new Set(wrote.slice(f.start - 1, f.end).filter(Boolean));
      // lines a merge settled are the merge's: the sides that changed this function are read from what each did to it
      const settled = [...who].some((c) => line.includes(c) && !sides.some((s) => s.commits.has(c)));
      const by = sides.filter((s, i) => [...who].some((c) => s.commits.has(c)) || (settled && touched[i].has(path) && hunksIn(repo, s, path, f.short)));
      return by.length > 1 ? [{ name: f.name, path, start: f.start, end: f.end, by }] : [];
    });
    // the innermost one says it best
    found.push(...here.filter((f) => !here.some((o) => o !== f && o.start >= f.start && o.end <= f.end && o.by.length === f.by.length)));
  }
  if (!found.length) return [];
  const files = new Map<string, string[]>();
  const flows = flowsOfRepo(db).map((f) => ({ name: f.name, info: flowInfo(repo, db, f.entry, files, 7) }));
  const through = (f: (typeof found)[number]) => flows.filter((x) => x.info?.fns.some((n) => n.path === f.path && n.start === f.start)).map((x) => x.name);
  const said = (s: Side): SharedSide => [...s.reqs].map(([id, criteria]) => ({ id, criteria })).sort((a, b) => b.criteria.length - a.criteria.length);
  const out: Shared[] = [];
  /** What each commit on this branch changed, a merge beside where it was merged. */
  const changed = gitlog.git(repo, ["-c", "core.quotePath=false", "log", "--first-parent", "-m", "--name-only", "--no-renames", "--format=%x00%H %P", `${base}..HEAD`], false).split("\0").slice(1).map((c) => lines(c)).map(([shas, ...files]) => ({ sha: shas.split(" ")[0], tip: shas.split(" ")[2] ?? "", files: files.filter((f) => tests.has(f)) }));
  sides.forEach((a, i) => sides.slice(i + 1).forEach((b) => {
    const fns = found.filter((f) => f.by.includes(a) && f.by.includes(b));
    if (!fns.length) return;
    let since: string[] | null = null;
    let named: Shared["tests"] = [];
    let newTest = (_path: string, _line: number) => false;
    // which parts of the two were written without the other's code, of those that changed what they share
    const here = new Set(fns.map((f) => f.path));
    const did = (p: Piece) => lines(gitlog.git(repo, ["-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", p.from, p.to], false)).some((f) => here.has(f));
    const saw = (p: Piece, o: Piece) => gitlog.mergeBase(repo, p.from, o.to) === o.to;
    const apart = a.pieces.filter(did).flatMap((p) => b.pieces.filter(did).flatMap((q) => (p.merged && q.merged && !saw(p, q) && !saw(q, p) ? [Math.max(p.order, q.order)] : [])));
    if (apart.length) {
      const met = Math.max(...apart);
      const own = new Set(sides.flatMap((s) => s.pieces.flatMap((p) => [...p.commits])));
      const after = new Set(line.slice(met).filter((c) => !own.has(c)));
      const joined = new Set(after);
      // one that goes on with its own rules, with the other's code there: what its tests reach counts too
      for (const [x, y] of [[a, b], [b, a]]) for (const p of x.pieces.slice(1)) if (y.pieces.some((q) => saw(p, q))) for (const c of p.commits) after.add(c);
      const wrote = new Map([...new Set(changed.filter((c) => after.has(c.sha) || after.has(c.tip)).flatMap((c) => c.files))].map((t) => [t, gitlog.git(repo, ["blame", "-s", "-l", `^${base}`, "--", t], false).split("\n").map((l) => after.has(l.slice(0, 40)) && A_TEST.test(l))]));
      since = [...wrote].filter(([, ls]) => ls.some(Boolean)).map(([t]) => t).sort();
      // listed by name: those in files begun to try them together, not each test of the rules it went on with
      const together = new Set(changed.filter((c) => joined.has(c.sha) && !own.has(c.tip)).flatMap((c) => c.files));
      named = [...wrote].filter(([path]) => together.has(path)).flatMap(([path, ls]) => readLines(repo, path).flatMap((t, i) => {
        const name = ls[i] ? /\b(?:it|test)(?:\.\w+)?\s*\(\s*(["'`])(.+?)\1\s*,/.exec(t)?.[2] : null;
        return name ? [{ path, name }] : [];
      }));
      newTest = (path, l) => !!wrote.get(path)?.[l - 1];
    }
    const ways = fns.map((f) => ({ f, flows: through(f) }));
    // "/" alone is too common a text in tests to tell a request for it from anything else
    const address = (flow: string) => flow.replace(/^(?=\/)/, "screen ");
    const reached = since?.length ? reachedBy(db, [...new Set(ways.flatMap((w) => w.flows.map(address)))].filter((x) => /^\S+ \//.test(x)), (p) => files.get(p) ?? files.set(p, readLines(repo, p)).get(p)!, newTest) : null;
    const tried = (f: (typeof found)[number], flows: string[]) => (!reached || flows.every((x) => !/ \/./.test(address(x))) ? (reached?.calls.has(f.name) ? true : null) : reached.calls.has(f.name) || flows.some((x) => reached.asks.has(address(x))));
    out.push({ names: [titleOf(repo, a), titleOf(repo, b)], sides: [said(a), said(b)], fns: ways.map(({ f, flows }) => ({ name: f.name, at: `${f.path}:${f.start}`, flows, tried: tried(f, flows) })), since, tests: named });
  }));
  return out;
}

/** Whether what a side did to a file is inside this function: git names the one a hunk is in. */
function hunksIn(repo: string, s: Side, path: string, short: string): boolean {
  const name = new RegExp(`\\b${short.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
  return gitlog.git(repo, ["diff", "-U0", "--no-color", "--no-renames", s.from, s.to, "--", path], false).split("\n").some((l) => (l.startsWith("@@") ? name.test(l.replace(/^@@[^@]*@@/, "")) : /^[+-](?![+-])/.test(l) && /\b(function|const|def|fun|func|class)\b/.test(l) && name.test(l)));
}

/** What to say of it, for someone who doesn't read code. */
export function sharedSays(x: Shared): string {
  const n = x.fns.length;
  const how = `Both changed ${n === 1 ? "the same piece of code" : `the same ${n} pieces of code`}`;
  if (!x.since) return `${how}, one after the other: whoever built the second had the first there.`;
  const missed = notTried(x);
  const where = x.since.join(", ");
  return `${how}, and each was built without the other. ${!x.since.length ? "No test has been written since they were put together." : missed.length ? `Tests were written since they were put together, in ${where}, but none was found that tries ${missed.join(", ")}.` : `Tests were written since they were put together, in ${where}.`}`;
}
/** What both changed and no test written since was found to reach. */
export const untried = (x: Shared) => x.fns.filter((f) => f.tried === false);
/** The same, by what a person does there when it's something they do: "POST /api/items/[id]/on-us" is "on us". Else by the code's name. */
export function notTried(x: Shared): string[] {
  const does = (flow: string) => /^(?:POST|PUT|PATCH|DELETE) (\S+)/.exec(flow)?.[1].split("/").filter((p) => p && !/^[:[{<]/.test(p)).pop()?.replace(/[-_]/g, " ");
  return [...new Set(untried(x).flatMap((f) => {
    const steps = f.flows.map(does).filter((s): s is string => !!s);
    return steps.length ? steps.map((s) => `“${s}”`) : [f.name];
  }))];
}
/** Whether someone has tried the two together, as far as can be told. */
export const settledByTests = (x: Shared) => !!x.since?.length && !untried(x).length;

// ---------------------------------------------------------------- what was asked for

/** One thing that was asked for: a merged branch, or a commit that brought its words and code. */
export interface AskedFor {
  title: string;
  reqs: { id: string; criteria: string[] }[]; // what it rewords
}
export interface Asks {
  asks: AskedFor[];
  /** Which of them first had something in a file; "joined": it came once they were put together. null: it was there before, or can't be told. */
  whose: (path: string, has: (text: string) => boolean) => number | "joined" | null;
  /** Whose code brought any of these words. */
  says: (words: string[]) => number[];
}

/** What people call it: the pull request's title, the commit that brought the code when there's one, or the branch. */
function titleOf(repo: string, s: Side): string {
  const said = s.merge ? gitlog.git(repo, ["show", "-s", "--format=%B", s.merge], false).trim() : "";
  const [subject, ...body] = said.split("\n").map((l) => l.trim()).filter(Boolean);
  if (/^Merge pull request #\d+/.test(subject ?? "") && body.length) return body[0];
  const subjects = [...(s.merge ? s.pieces[0].commits : s.commits)].filter((c) => lines(gitlog.git(repo, ["show", "--format=", "--name-only", c], false)).some((f) => !f.startsWith(`${REQS_DIR}/`))).map((c) => gitlog.git(repo, ["show", "-s", "--format=%s", c], false).trim());
  if (subjects.length === 1) return subjects[0].replace(/\s*\(#\d+\)$/, "");
  const branch = /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(subject ?? "")?.[1] ?? /^Merge pull request #\d+ from [^/\s]+\/(\S+)/.exec(subject ?? "")?.[1];
  const words = branch?.split("/").pop()!.replace(/[-_]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : (subjects[0] ?? "This branch");
}

const keptAsks = new Map<string, { sides: Side[]; asks: AskedFor[] }>();
/** The things this change was asked for, when it's more than one and git tells them apart. */
export function asksOf(repo: string, base: string): Asks | null {
  const key = [repo, base, gitlog.head(repo)].join("\t");
  if (!keptAsks.has(key)) {
    if (keptAsks.size > 20) keptAsks.clear();
    const { sides } = sidesOf(repo, base);
    keptAsks.set(key, { sides, asks: sides.map((s) => ({ title: titleOf(repo, s), reqs: [...s.reqs].map(([id, criteria]) => ({ id, criteria })) })) });
  }
  const { sides, asks } = keptAsks.get(key)!;
  if (sides.length < 2) return null;
  let brought: string[] | null = null;
  const held = new Map<string, string>();
  const at = (rev: string, path: string) => {
    const k = `${rev}:${path}`;
    if (!held.has(k)) held.set(k, gitlog.git(repo, ["show", k], false));
    return held.get(k)!;
  };
  const inOrder = sides.map((_, i) => i).sort((a, b) => sides[a].order - sides[b].order);
  return {
    asks,
    whose: (path, has) => {
      if (has(at(base, path))) return null;
      // one built on top of what brought it has it too, and didn't bring it
      return inOrder.find((i) => sides[i].pieces.some((p) => has(at(p.to, path)) && !has(at(p.from, path)))) ?? (sides.every((s) => s.merged) ? "joined" : null);
    },
    says: (words) => {
      const plain = (t: string) => t.replace(/&apos;|&#39;|’/g, "'").replace(/\s+/g, " ").toLowerCase();
      brought ??= sides.map((s) => plain(
        [...(s.merged ? s.pieces.map((p) => [p.from, p.to]) : [...s.commits].map((c) => [`${c}^`, c]))].map(([a, b]) => gitlog.git(repo, ["diff", "--no-color", "-U0", a, b, "--", ".", `:(exclude)${REQS_DIR}`, ":(exclude)*test*", ":(exclude)*.md"], false).split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).map((l) => l.slice(1)).join("\n")).join("\n")));
      const any = words.map(plain).filter((t) => t.length > 5);
      return brought.flatMap((text, i) => (any.some((t) => text.includes(t)) ? [i] : []));
    },
  };
}
