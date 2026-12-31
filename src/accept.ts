/**
 * Accepting a build (#69). Reviewing a change to a requirement means reviewing only what changed: each changed
 * criterion as a word diff against the base branch, then the outcome before and after, captured from the running
 * app by codeistory (not by the agent). Unchanged criteria fold to one line. It's part of the page for a change
 * (change.ts), beside the screens. Two outcomes:
 *   accept     the requirement is confirmed again, against the code as it now is
 *   send back  one sentence, kept on the requirement as the agent's next instruction; it reads "sent back" until
 *              the code changes again
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as gitlog from "./gitlog.ts";
import { baseOf } from "./basetests.ts";
import { appData, type AppCriterion, type AppReq, type Proof } from "./app.ts";
import { differing, loadAgreed, who, wordsOf } from "./agreed.ts";
import { coverage, loadReqs, parseReq, saveReq, setStatus, type Req } from "./reqs.ts";
import { shotsBefore } from "./shots.ts";
import { UserError, type DB } from "./store.ts";

const SENT_FILE = join(".codeistory", "sent-back.json");

export type Word = { t: string; op: "=" | "+" | "-" };
/** A word-level diff, by longest common subsequence. A sentence written anew is given whole, old then new: picked apart, neither can be read. */
export function wordDiff(a: string, b: string): Word[] {
  const x = a.split(/(\s+)/).filter(Boolean);
  const y = b.split(/(\s+)/).filter(Boolean);
  const n = x.length;
  const m = y.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: Word[] = [];
  const push = (t: string, op: Word["op"]) => {
    const last = out[out.length - 1];
    if (last && last.op === op) last.t += t;
    else out.push({ t, op });
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) push(x[i++], (j++, "="));
    else if (L[i + 1][j] >= L[i][j + 1]) push(x[i++], "-");
    else push(y[j++], "+");
  }
  while (i < n) push(x[i++], "-");
  while (j < m) push(y[j++], "+");
  const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
  const kept = out.filter((w) => w.op === "=").reduce((k, w) => k + words(w.t), 0);
  if (a && b && out.length > 4 && kept < Math.max(words(a), words(b)) / 2) return [{ t: a, op: "-" }, { t: b, op: "+" }];
  // a lone word kept between two changes reads better as part of one
  const read: Word[] = [];
  for (let k = 0; k < out.length; ) {
    if (out[k].op === "=") {
      read.push(out[k++]);
      continue;
    }
    let gone = "";
    let come = "";
    for (; k < out.length; k++) {
      if (out[k].op === "-") gone += out[k].t;
      else if (out[k].op === "+") come += out[k].t;
      else if (words(out[k].t) <= 1 && k + 1 < out.length) (gone += out[k].t), (come += out[k].t);
      else break;
    }
    if (gone) read.push({ t: gone, op: "-" });
    if (come) read.push({ t: come, op: "+" });
  }
  return read;
}

const git = gitlog.tryGit;
export { baseOf };

export interface AcceptView {
  req: AppReq;
  base: { ref: string; sha: string; branch: string | null };
  changed: { id: string; kind: "changed" | "added"; words: Word[]; after: AppCriterion; before: Proof[]; warn: string | null }[];
  about: { id: "Title" | "Outcome"; words: Word[] }[]; // when those changed
  removed: { id: string; text: string }[];
  unchanged: AppCriterion[];
  since: { id: string; words: Word[]; reworded: boolean }[]; // of what's new here, what came after a person agreed to the rest of it
  newAgreed: boolean; // what's new here is agreed to; what was there before can still wait
  waiting: { id: string; words: Word[] }[]; // the same as on the base, where nobody agreed to them either: against what was last agreed
  sentBack: { at: string; note: string } | null;
}

export async function acceptView(repo: string, db: DB, id: string, data?: { reqs: AppReq[] }): Promise<AcceptView> {
  const d = data ?? (await appData(repo, db));
  const req = d.reqs.find((r) => r.id === id);
  if (!req) throw new UserError(`no requirement ${id}`);
  const base = baseOf(repo);
  const oldText = git(repo, ["show", `${base.sha}:${req.file}`]);
  // uncommitted edits on the default branch: compare with HEAD
  const old = oldText ? parseReq(oldText, req.file) : null;
  const before = shotsBefore(repo, base.sha).filter((s) => req.flows.some((f) => f.path === s.path));
  const beforeProof: Proof[] = before.map((s) => (s.kind === "screen" && s.image ? { kind: "screen" as const, image: s.dir + s.image, url: s.url, title: s.title, ok: s.ok } : { kind: "response" as const, url: s.url, status: s.status, body: s.body, ok: s.ok }));
  const changed: AcceptView["changed"] = [];
  // files that differ from the base, committed or not: a test that proves new words should be one of them
  const touched = new Set((git(repo, ["diff", "--name-only", base.sha]) ?? "").split("\n").concat((git(repo, ["ls-files", "--others", "--exclude-standard"]) ?? "").split("\n")).filter(Boolean));
  const unchanged: AppCriterion[] = [];
  for (const c of req.criteria) {
    const was = old?.criteria.find((x) => x.id === c.id);
    if (was && was.text.trim() === c.text.trim()) unchanged.push(c);
    else {
      const tests = c.proof.filter((p): p is Extract<Proof, { kind: "test" }> => p.kind === "test" && p.ok === true);
      const fresh = tests.some((t) => t.at && touched.has(t.at.replace(/:\d+$/, "")));
      const warn = tests.length && !fresh ? `Proved by ${tests.map((t) => t.name).join(", ")}, which didn't change on this branch: check ${tests.length === 1 ? "it tests" : "they test"} the new words.` : null;
      changed.push({ id: c.id, kind: was ? "changed" : "added", words: wordDiff(was?.text ?? "", c.text), after: c, before: c.verify === "screen" || c.verify === "api" ? beforeProof.filter((p) => (c.verify === "screen" ? p.kind === "screen" : p.kind === "response")) : [], warn });
    }
  }
  const removed = (old?.criteria ?? []).filter((x) => !req.criteria.some((c) => c.id === x.id)).map((x) => ({ id: x.id, text: x.text }));
  const about: AcceptView["about"] = [];
  if (!old && req.outcome.trim()) about.push({ id: "Outcome", words: [{ t: req.outcome.trim(), op: "+" }] });
  if (old && old.title !== req.title) about.push({ id: "Title", words: wordDiff(old.title, req.title) });
  if (old && old.outcome.trim() !== req.outcome.trim()) about.push({ id: "Outcome", words: wordDiff(old.outcome.trim(), req.outcome.trim()) });
  const shown = new Set([...changed, ...removed, ...about].map((x) => x.id.toLowerCase()));
  const last = loadAgreed(repo).get(id)?.words ?? {}, words = wordsOf(req as unknown as Req);
  const waiting = req.unagreed.filter((k) => !shown.has(k.toLowerCase())).map((k) => ({ id: k === "title" ? "Title" : k === "outcome" ? "Outcome" : k, words: wordDiff(last[k] ?? "", words[k] ?? "") }));
  // agreed to here, and more came: against what they agreed to, not against the main branch
  const key = (id: string) => (id === "Title" || id === "Outcome" ? id.toLowerCase() : id);
  const fresh = [...shown].filter((k) => req.unagreed.some((u) => u.toLowerCase() === k));
  const was = old ? wordsOf(old) : {};
  // agreed here: the rest of what's new is, or what was agreed isn't what the main branch says
  const here = !!req.agreedBy && (fresh.length < shown.size || fresh.some((k) => Object.keys(last).some((x) => x.toLowerCase() === k && last[x] !== was[x])));
  const since = !here || !fresh.length ? [] : [...changed, ...removed, ...about].filter((x) => fresh.includes(x.id.toLowerCase())).map((x) => ({ id: x.id, words: wordDiff(last[key(x.id)] ?? "", words[key(x.id)] ?? ""), reworded: last[key(x.id)] !== undefined }));
  return { req, base, since, about, changed, removed, unchanged: unchanged.filter((c) => !waiting.some((x) => x.id === c.id)), waiting, newAgreed: shown.size > 0 && !!req.agreedBy && !req.unagreed.some((k) => shown.has(k.toLowerCase())), sentBack: sentBackOf(repo, db, id, req.isNow) };
}

interface Sent {
  at: string;
  note: string;
  hash: string;
}
/** What was said about each requirement and may still be to do: more than one thing can be. */
export function loadSent(repo: string): Record<string, Sent[]> {
  try {
    const kept = JSON.parse(readFileSync(join(repo, SENT_FILE), "utf8")) as Record<string, Sent | Sent[]>;
    return Object.fromEntries(Object.entries(kept).map(([id, s]) => [id, Array.isArray(s) ? s : [s]]));
  } catch {
    return {};
  }
}
/** Sent back, and the code hasn't changed since: the agent hasn't acted on it yet. */
export function sentBackOf(repo: string, db: DB, id: string, isNow?: (hash: string) => boolean): { at: string; note: string } | null {
  const all = loadSent(repo)[id];
  if (!all) return null;
  return standing(all, isNow ?? coverage(repo, db).reqs.find((x) => x.id === id)?.isNow ?? (() => false));
}
/** Of what was sent back, what the code hasn't changed since. */
export function standing(all: Sent[] | undefined, now: (hash: string) => boolean): { at: string; note: string } | null {
  const still = (all ?? []).filter((s) => now(s.hash));
  return still.length ? { at: still.at(-1)!.at, note: still.map((s) => s.note).join(" / ") } : null;
}

export function sendBack(repo: string, db: DB, id: string, note: string) {
  const text = note.trim();
  if (!text) throw new UserError("say what's wrong: it's the agent's next instruction");
  const r = loadReqs(repo).find((x) => x.id === id);
  if (!r) throw new UserError(`no requirement ${id}`);
  const day = new Date().toISOString().slice(0, 10);
  r.notes = `${r.notes ? r.notes.trim() + "\n\n" : ""}Sent back on ${day}: ${text}`;
  if (r.status === "confirmed") r.status = "changed";
  saveReq(repo, r);
  const view = coverage(repo, db).reqs.find((x) => x.id === id);
  const hash = view?.hashNow ?? "";
  const all = loadSent(repo);
  // what was said before and nobody acted on yet still stands
  all[id] = [...(all[id] ?? []).filter((s) => (view ? view.isNow(s.hash) : s.hash === hash) && s.note !== text), { at: new Date().toISOString(), note: text, hash }];
  mkdirSync(join(repo, ".codeistory"), { recursive: true });
  writeFileSync(join(repo, SENT_FILE), JSON.stringify(all, null, 1));
  return r;
}

/** What a person said to something left open: a line of `## Decided` in the requirement's file. */
export interface Decided {
  question: string;
  answer: string | null; // null: it stays as it is
  by: string;
  at: string; // the day
  rules: string[]; // the criteria that say it now, named by whoever built it: "A6", "R-012/A7"
}
const LEAVE = "Leave it as it is";
const flat = (t: string) => t.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
export function readDecided(line: string): Decided | null {
  const m = /^(.*?)\s*\*\*((?:(?!\*\*).)+)\*\*\s*\((.+), (\d{4}-\d\d-\d\d)\)(?:\s*(?:→|->)\s*(.+))?$/.exec(line);
  if (!m) return null;
  return { question: m[1], answer: m[2] === LEAVE ? null : m[2], by: m[3], at: m[4], rules: m[5]?.match(/(?:R-\d+\/)?A\d+/g) ?? [] };
}

/** What was left open for a person, settled: an answer is work for the agent until a rule says it; none means it stays as it is. */
export function settleOpen(repo: string, db: DB, id: string, item: string, answer: string) {
  const r = loadReqs(repo).find((x) => x.id === id);
  if (!r) throw new UserError(`no requirement ${id}`);
  if (!r.leftOpen?.includes(item)) throw new UserError("that isn't open any more: reload the page.");
  r.leftOpen = r.leftOpen.filter((x) => x !== item);
  r.decided = [...(r.decided ?? []), `${flat(item)} **${flat(answer) || LEAVE}** (${who(repo)}, ${new Date().toISOString().slice(0, 10)})`];
  saveReq(repo, r);
  return r;
}

/** Someone thought again: what they decided is asked anew. */
export function askAgain(repo: string, id: string, question: string) {
  const r = loadReqs(repo).find((x) => x.id === id);
  const line = r?.decided?.find((l) => readDecided(l)?.question === question);
  if (!r || !line) throw new UserError("that isn't there any more: reload the page.");
  r.decided = r.decided!.filter((l) => l !== line);
  r.leftOpen = [...(r.leftOpen ?? []), question];
  saveReq(repo, r);
  return r;
}

/** `seen`: the words the person was looking at, so that agreeing is never to others. */
/** `only`: the words agreed to, by criterion, "title" or "outcome"; the others go on waiting. */
export function accept(repo: string, db: DB, id: string, seen?: Pick<Req, "title" | "outcome"> & { criteria: { id: string; text: string }[] }, only?: unknown) {
  if (only !== undefined && !(Array.isArray(only) && only.length && only.every((k) => typeof k === "string"))) throw new UserError("only: the criteria agreed to");
  const r = loadReqs(repo).find((x) => x.id === id);
  if (seen && r && differing(wordsOf(seen as Req), wordsOf(r)).length) throw new UserError(`${id}'s words changed since you opened the page: reload it and read them again.`);

  const all = loadSent(repo);
  delete all[id];
  mkdirSync(join(repo, ".codeistory"), { recursive: true });
  writeFileSync(join(repo, SENT_FILE), JSON.stringify(all, null, 1));
  return setStatus(repo, db, id, "confirmed", only as string[] | undefined);
}

// ---------------------------------------------------------------- outcome review on the PR (#70)

export interface Outcome {
  id: string;
  title: string;
  status: string;
  proved: number;
  of: number;
  failing: string[]; // criteria that fail
  why: string[]; // what a reader couldn't see from the test report: the base branch's version of an edited test
  changes: { id: string; kind: "changed" | "added" | "removed"; words: Word[] }[];
  accepted: boolean | null; // its words changed here: has a person accepted it (status confirmed)? null: nothing to accept
  agreedBy: string | null; // the name on the latest agreement: a claim, not proof of who
  gone: string[]; // flows it had when agreed, which this change removed
  codeOnly: boolean; // its code changed, its words didn't
}

/** What a change does to agreed outcomes: the requirements it touches, their words against the base, their proof. */
export function outcomeReview(repo: string, db: DB, base: string, ids: string[]): Outcome[] {
  if (!ids.length) return [];
  const cov = coverage(repo, db, { base: { ref: "the base branch", sha: base, branch: null } });
  // what this change takes out: a flow it removed is its doing; one that was already missing isn't
  const takenOut = [git(repo, ["diff", "-U0", "--no-renames", base]) ?? ""].flatMap((d) => d.split("\n").filter((l) => l.startsWith("-"))).join("\n").toLowerCase();
  const byThis = (flow: string) => (flow.split(/[^\w-]+/).filter((w, i, all) => w.length > 1 && !new RegExp(`[:{\\[]${w}`).test(flow) && (i > 0 || all.length === 1)).pop() ?? flow).toLowerCase();
  const out: Outcome[] = [];
  for (const r of cov.reqs.filter((x) => ids.includes(x.id))) {
    const oldText = git(repo, ["show", `${base}:${r.path}`]);
    const old = oldText ? parseReq(oldText, r.path) : null;
    const changes: Outcome["changes"] = [];
    if (old && old.title !== r.title) changes.push({ id: "Title", kind: "changed", words: wordDiff(old.title, r.title) });
    if (old && old.outcome.trim() !== r.outcome.trim()) changes.push({ id: "Outcome", kind: "changed", words: wordDiff(old.outcome.trim(), r.outcome.trim()) });
    for (const c of r.criteria) {
      const was = old?.criteria.find((x) => x.id === c.id);
      if (!was || was.text.trim() !== c.text.trim()) changes.push({ id: c.id, kind: was ? "changed" : "added", words: wordDiff(was?.text ?? "", c.text) });
    }
    for (const c of old?.criteria ?? []) if (!r.criteria.some((x) => x.id === c.id)) changes.push({ id: c.id, kind: "removed", words: [{ t: c.text, op: "-" }] });
    out.push({
      id: r.id,
      title: r.title,
      status: r.status,
      proved: r.verified,
      of: r.criteria.length,
      failing: r.criteria.filter((c) => c.state === "failing").map((c) => c.id),
      why: r.criteria.flatMap((c) => c.evidence.filter((e) => e.old).map((e) => `${r.id} ${c.id}: ${e.text}`)),
      changes,
      // the status in the file isn't enough: these exact words have to be on record as agreed (src/agreed.ts)
      accepted: changes.length || !old || r.unagreed.length ? r.status === "confirmed" : null,
      agreedBy: r.agreedBy?.by ?? null,
      gone: r.gone.filter((f) => takenOut.includes(byThis(f))),
      codeOnly: !changes.length && !!old,
    });
  }
  return out;
}

/** Markdown for a PR comment: removed words struck through, added words bold. */
export function wordsMarkdown(words: Word[]): string {
  const esc = (t: string) => t.replace(/([|*_~`\\])/g, "\\$1");
  return words
    .map((w, i) => {
      if (w.op === "=" || !w.t.trim()) return w.op === "=" ? esc(w.t) : w.t;
      const mark = w.op === "+" ? "**" : "~~";
      // a removal straight before an addition reads as two words, not one
      const gap = w.op === "-" && words[i + 1]?.op === "+" && !/\s$/.test(w.t) ? " " : "";
      return `${w.t.match(/^\s*/)![0]}${mark}${esc(w.t.trim())}${mark}${w.t.match(/\s*$/)![0]}${gap}`;
    })
    .join("");
}
