/**
 * Accepting a build (#69). Reviewing a change to a requirement means reviewing only what changed: each changed
 * criterion as a word diff against the base branch, then the outcome before and after, captured from the running
 * app by codeistory (not by the agent). Unchanged criteria fold to one line. Two outcomes:
 *   accept     the requirement is confirmed again, against the code as it now is
 *   send back  one sentence, kept on the requirement as the agent's next instruction; it reads "sent back" until
 *              the code changes again
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appData, type AppCriterion, type AppReq, type Proof } from "./app.ts";
import { coverage, loadReqs, parseReq, saveReq, setStatus } from "./reqs.ts";
import { shotsBefore } from "./shots.ts";
import { UserError, type DB } from "./store.ts";

const SENT_FILE = join(".codeistory", "sent-back.json");

export type Word = { t: string; op: "=" | "+" | "-" };
/** A word-level diff, by longest common subsequence. */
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
  return out;
}

function git(repo: string, args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}
/** Where this branch started from: the merge base with the default branch (or HEAD on it). */
export function baseOf(repo: string): { ref: string; sha: string; branch: string | null } {
  const branch = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const remoteHead = git(repo, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  // the local default branch first: it's where agreed requirements live, and it may be ahead of the remote
  const local = remoteHead?.replace(/^origin\//, "");
  const candidates = [local, "main", "master", remoteHead, "origin/main", "origin/master"].filter((x): x is string => !!x && !!git(repo, ["rev-parse", "--verify", "--quiet", x]));
  for (const ref of candidates) {
    const mb = git(repo, ["merge-base", "HEAD", ref]);
    if (mb) return { ref, sha: mb, branch };
  }
  return { ref: "HEAD", sha: git(repo, ["rev-parse", "HEAD"]) ?? "HEAD", branch };
}

export interface AcceptView {
  req: AppReq;
  base: { ref: string; sha: string; branch: string | null };
  changed: { id: string; kind: "changed" | "added"; words: Word[]; after: AppCriterion; before: Proof[]; warn: string | null }[];
  removed: { id: string; text: string }[];
  unchanged: AppCriterion[];
  sentBack: { at: string; note: string } | null;
}

export async function acceptView(repo: string, db: DB, id: string): Promise<AcceptView> {
  const d = await appData(repo, db);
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
  return { req, base, changed, removed, unchanged, sentBack: sentBackOf(repo, db, id) };
}

function loadSent(repo: string): Record<string, { at: string; note: string; hash: string }> {
  try {
    return JSON.parse(readFileSync(join(repo, SENT_FILE), "utf8"));
  } catch {
    return {};
  }
}
/** Sent back, and the code hasn't changed since: the agent hasn't acted on it yet. */
export function sentBackOf(repo: string, db: DB, id: string): { at: string; note: string } | null {
  const s = loadSent(repo)[id];
  if (!s) return null;
  const now = coverage(repo, db).reqs.find((r) => r.id === id)?.hashNow;
  return now === s.hash ? { at: s.at, note: s.note } : null;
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
  const hash = coverage(repo, db).reqs.find((x) => x.id === id)?.hashNow ?? "";
  const all = loadSent(repo);
  all[id] = { at: new Date().toISOString(), note: text, hash };
  mkdirSync(join(repo, ".codeistory"), { recursive: true });
  writeFileSync(join(repo, SENT_FILE), JSON.stringify(all, null, 1));
  return r;
}

export function accept(repo: string, db: DB, id: string) {
  const all = loadSent(repo);
  delete all[id];
  mkdirSync(join(repo, ".codeistory"), { recursive: true });
  writeFileSync(join(repo, SENT_FILE), JSON.stringify(all, null, 1));
  return setStatus(repo, db, id, "confirmed");
}

// ---------------------------------------------------------------- outcome review on the PR (#70)

export interface Outcome {
  id: string;
  title: string;
  status: string;
  proved: number;
  of: number;
  failing: string[]; // criteria that fail
  changes: { id: string; kind: "changed" | "added" | "removed"; words: Word[] }[];
  accepted: boolean | null; // its words changed here: has a person accepted it (status confirmed)? null: nothing to accept
  codeOnly: boolean; // its code changed, its words didn't
}

/** What a change does to agreed outcomes: the requirements it touches, their words against the base, their proof. */
export function outcomeReview(repo: string, db: DB, base: string, ids: string[]): Outcome[] {
  if (!ids.length) return [];
  const cov = coverage(repo, db);
  const out: Outcome[] = [];
  for (const r of cov.reqs.filter((x) => ids.includes(x.id))) {
    const oldText = git(repo, ["show", `${base}:${r.path}`]);
    const old = oldText ? parseReq(oldText, r.path) : null;
    const changes: Outcome["changes"] = [];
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
      changes,
      accepted: changes.length || !old ? r.status === "confirmed" : null,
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
