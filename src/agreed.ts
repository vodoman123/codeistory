/**
 * What people agreed to, word for word. Each time a person agrees, a small file is added to reqs/agreed/ with the words
 * that were new to the agreement. Read in order, the files say what's agreed now; a requirement whose words differ from
 * that is waiting for a person, whatever the status in its file says.
 *
 *   reqs/agreed/2026-12-28-R-001-7f3a.json
 *   { "kind": "requirement", "subject": "R-001", "decision": "agreed",
 *     "before": { "A1": "…" }, "after": { "A1": "…" },     null: not there before, or removed
 *     "flows": ["DELETE /items/:id"],                      what carried it out then: one that goes missing is reported
 *     "tests": { "A2": "9f3c…" },                          tests that differ from the main branch's, agreed with it
 *     "by": "Pat", "at": "2026-12-28T10:12:00.000Z" }
 *
 * A screen a change alters is answered the same way (src/screens.ts), by the picture's fingerprint:
 *   { "kind": "screen", "subject": "web /cart", "decision": "agreed" or "sent back", "note": "…", "for": ["R-001"],
 *     "before": "9f3c…", "after": "77ab…" }
 *
 * So is an endpoint whose answers or input differ (src/api.ts), with the differences in words:
 *   { "kind": "api", "subject": "web GET /api/rooms", "decision": "agreed", "for": [], "changes": ["capacity is gone (number)"],
 *     "after": "a7c0…" }
 *
 * What a person asked for by sending something back stands until one says it's done: with "It's put right", or by agreeing
 * with it named in "met". Agreeing to a screen as it is now doesn't settle what's still missing from it.
 *
 * No commit is named, so a rebase or a squash merge changes nothing; one file per decision, so two people deciding at
 * once don't conflict. "by" is the name git has, which is a claim: anything running as you can write it. On a team, an
 * approval on the pull request is what says who it was.
 *
 * Requirements agreed before these files existed count as agreed while their words match the main branch's.
 */

import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import * as gitlog from "./gitlog.ts";
import type { Req } from "./reqs.ts";

export const AGREED_DIR = join("reqs", "agreed");

type Words = Record<string, string | null>;
export interface Agreement {
  kind: "requirement";
  subject: string;
  decision: "agreed";
  before: Words;
  after: Words;
  flows: string[];
  tests?: Record<string, string>;
  by: string;
  at: string;
}
export interface Agreed {
  words: Record<string, string>;
  flows: string[];
  tests: Record<string, string>;
  by: string;
  at: string;
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
/** The words a person agrees to: the title, the outcome, and each criterion. */
export function wordsOf(r: Pick<Req, "title" | "outcome" | "criteria">): Record<string, string> {
  const out: Record<string, string> = { title: squash(r.title), outcome: squash(r.outcome) };
  // two criteria with one number: neither may hide the other
  for (const c of r.criteria) out[c.id] = out[c.id] === undefined ? squash(c.text) : `${out[c.id]} / ${squash(c.text)}`;
  return out;
}
/** The keys whose words differ, in the requirement's own order. */
export function differing(a: Record<string, string>, b: Record<string, string>): string[] {
  return [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => a[k] !== b[k]);
}

/** Every answer on file, oldest first. One that can't be read says nothing. */
function records<T extends { kind: string; subject: string; at: string }>(repo: string, kind: T["kind"], but?: Set<string>): T[] {
  const all: T[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(join(repo, AGREED_DIR)).filter((f) => f.endsWith(".json") && !but?.has(f));
  } catch {}
  for (const n of names) {
    try {
      const a = JSON.parse(readFileSync(join(repo, AGREED_DIR, n), "utf8")) as T;
      if (a.kind === kind && typeof a.subject === "string" && typeof a.at === "string") all.push(a);
    } catch {}
  }
  return all.sort((x, y) => x.at.localeCompare(y.at));
}

function write(repo: string, a: { subject: string; at: string }): string {
  const text = JSON.stringify(a, null, 2) + "\n";
  mkdirSync(join(repo, AGREED_DIR), { recursive: true });
  const slug = a.subject.replace(/[^\w-]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
  const path = join(AGREED_DIR, `${a.at.slice(0, 10)}-${slug}-${createHash("sha1").update(text).digest("hex").slice(0, 6)}.json`);
  writeFileSync(join(repo, path), text);
  return path;
}
/** The name an answer is saved under: git's, whoever is at the keyboard. */
export const who = (repo: string) => gitlog.git(repo, ["config", "user.name"], false).trim() || "unknown";
/** Always later than what it adds to, even on a clock that's behind. */
const after = (at?: string) => new Date(Math.max(Date.now(), at ? Date.parse(at) + 1 : 0)).toISOString();

export interface ScreenAnswer {
  kind: "screen";
  subject: string;
  for: string[]; // the requirements that asked for it; empty: nobody had
  before: string | null;
  after: string | null; // null: the screen was removed
  decision: "agreed" | "sent back";
  note?: string;
  met?: string[]; // what was asked before and is done now, whichever the answer
  saw?: (string | null)[]; // of a journey, whose `after` is its steps: what each step looked like; null: different each time
  by: string;
  at: string;
}
export const print = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 16);
const KEPT = join(".codeistory", "answered");
/** The picture an answer was about, on the machine it was given on. */
export function keptPicture(repo: string, fingerprint: string, ext: string): string {
  return join(repo, KEPT, fingerprint + ext);
}
/** Something a person asked for when they sent a screen or an endpoint back. It stands until a person says it's done. */
export interface Ask {
  note: string;
  by: string;
  seen: string | null; // the last picture (or differences) a person looked at and didn't call it done
}
/** The newest answer about something, unless it was withdrawn, and what's still asked of it. */
export interface Answered<A> {
  last: A | null;
  asks: Ask[];
}
function newest<A extends { kind: string; subject: string; decision: string; note?: string; met?: string[]; after: string | null; saw?: (string | null)[]; by: string; at: string }>(all: A[]): Map<string, Answered<A>> {
  const out = new Map<string, Answered<A>>();
  for (const a of all) {
    const was = out.get(a.subject) ?? { last: null, asks: [] };
    const looked = (x: A | null) => (x?.saw ? `${x.after} ${x.saw.join()}` : (x?.after ?? null)); // the same thing, looking the same
    const seen = (x: Ask) => ({ ...x, seen: looked(a) });
    if (a.decision === "put right") {
      const asks = a.note ? was.asks.filter((x) => x.note !== a.note) : [];
      out.set(a.subject, { last: was.last?.decision === "sent back" && !asks.some((x) => x.note === was.last!.note) ? null : was.last, asks });
      // agreeing to the very thing that was refused takes the refusal back; an answer from before `met` settled everything
    } else if (a.decision === "agreed") {
      const asks = a.met ? was.asks.filter((x) => !a.met!.includes(x.note) && x.seen !== looked(a)).map(seen) : [];
      // agreed, with something said beside it: fine as it is, and that's still to do
      out.set(a.subject, { last: a, asks: a.note ? [...asks.filter((x) => x.note !== a.note), { note: a.note, by: a.by, seen: looked(a) }] : asks });
    }
    if (a.decision === "sent back") {
      // said again about the same thing: the sentence was reworded
      const again = was.last?.decision === "sent back" && looked(was.last) === looked(a) ? was.last.note : null;
      const asks = was.asks.filter((x) => x.note !== again && x.note !== a.note && !a.met?.includes(x.note)).map(seen);
      out.set(a.subject, { last: a, asks: a.note ? [...asks, { note: a.note, by: a.by, seen: looked(a) }] : asks });
    }
  }
  return out;
}
/** The newest answer about each screen, and what's been asked of it that nobody has said is done. */
export const loadScreenAnswers = (repo: string): Map<string, Answered<ScreenAnswer>> => newest(records<ScreenAnswer>(repo, "screen"));
export function recordScreen(repo: string, a: Omit<ScreenAnswer, "kind" | "by" | "at">, picture: string | null): string {
  if (picture && a.after) {
    mkdirSync(join(repo, KEPT), { recursive: true });
    cpSync(picture, keptPicture(repo, a.after, extname(picture)));
  }
  return write(repo, { kind: "screen", ...a, by: who(repo), at: after(loadScreenAnswers(repo).get(a.subject)?.last?.at) } as ScreenAnswer);
}

export interface ApiAnswer {
  kind: "api";
  subject: string;
  for: string[];
  changes: string[]; // what was on the page
  after: string; // its fingerprint
  decision: "agreed" | "sent back";
  note?: string;
  met?: string[];
  by: string;
  at: string;
}
/** The newest answer about each endpoint, and what's been asked of it that nobody has said is done. */
export const loadApiAnswers = (repo: string): Map<string, Answered<ApiAnswer>> => newest(records<ApiAnswer>(repo, "api"));
export const recordApi = (repo: string, a: Omit<ApiAnswer, "kind" | "by" | "at">): string =>
  write(repo, { kind: "api", ...a, by: who(repo), at: after(loadApiAnswers(repo).get(a.subject)?.last?.at) } as ApiAnswer);

/** A person says what they sent back has been dealt with, though the screen or endpoint itself didn't change. */
export function recordPutRight(repo: string, about: { kind: "screen" | "api"; subject: string; note: string }): string {
  const was = (about.kind === "screen" ? loadScreenAnswers(repo) : loadApiAnswers(repo)).get(about.subject)?.last;
  return write(repo, { kind: about.kind, subject: about.subject, for: was?.for ?? [], decision: "put right", note: about.note, by: who(repo), at: after(was?.at) } as unknown as ApiAnswer);
}

/** The screens and endpoints a person has answered since this commit, each with that answer. */
export function answeredSince(repo: string, sha: string): Map<string, ScreenAnswer | ApiAnswer> {
  const had = new Set((gitlog.tryGit(repo, ["ls-tree", "--name-only", sha, `${AGREED_DIR}/`]) ?? "").split("\n").map((p) => p.split("/").pop()!));
  const said = (a: ScreenAnswer | ApiAnswer) => a.decision === "agreed" || a.decision === "sent back";
  return new Map([...records<ScreenAnswer>(repo, "screen", had), ...records<ApiAnswer>(repo, "api", had)].filter(said).map((a) => [`${a.kind} ${a.subject}`, a]));
}

/** What's agreed now, by requirement. */
export function loadAgreed(repo: string): Map<string, Agreed> {
  const out = new Map<string, Agreed>();
  for (const a of records<Agreement>(repo, "requirement").filter((x) => x.decision === "agreed" && x.after)) {
    const now = out.get(a.subject) ?? { words: {}, flows: [], tests: {}, by: "", at: "" };
    for (const [k, v] of Object.entries(a.after)) {
      if (v === null) delete now.words[k];
      else now.words[k] = v;
    }
    out.set(a.subject, { words: now.words, flows: a.flows ?? [], tests: { ...now.tests, ...a.tests }, by: a.by, at: a.at });
  }
  return out;
}

/** A person agrees to a requirement as it's written, or to only some of its words. Nothing is written when it says nothing new. `was`: the words agreed before there were records. */
export function agree(repo: string, r: Req, flows: string[], tests: Record<string, string> = {}, was: Record<string, string> = {}, only?: string[]): string | null {
  const now = loadAgreed(repo).get(r.id);
  const words = wordsOf(r);
  const keys = differing(now?.words ?? {}, words).filter((k) => !only || only.includes(k));
  if (now && !keys.length && now.flows.join("\n") === flows.join("\n") && Object.entries(tests).every(([k, v]) => now.tests[k] === v)) return null;
  const a: Agreement = {
    kind: "requirement",
    subject: r.id,
    decision: "agreed",
    before: Object.fromEntries(keys.map((k) => [k, (now ? now.words : was)[k] ?? null])),
    after: Object.fromEntries(keys.map((k) => [k, words[k] ?? null])),
    flows,
    ...(Object.keys(tests).length ? { tests } : {}),
    by: who(repo),
    at: after(now?.at),
  };
  return write(repo, a);
}

/** The coding agent a command is running under, when it says so in the environment. */
export function runningAgent(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.CLAUDECODE ? "Claude Code" : env.CURSOR_AGENT ? "Cursor" : env.GEMINI_CLI ? "Gemini CLI" : env.CODEX_SANDBOX ? "Codex" : null;
}
