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
 * No commit is named, so a rebase or a squash merge changes nothing; one file per decision, so two people deciding at
 * once don't conflict. "by" is the name git has, which is a claim: anything running as you can write it. On a team, an
 * approval on the pull request is what says who it was.
 *
 * Requirements agreed before these files existed count as agreed while their words match the main branch's.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
  return Object.fromEntries([["title", squash(r.title)], ["outcome", squash(r.outcome)], ...r.criteria.map((c) => [c.id, squash(c.text)])]);
}
/** The keys whose words differ, in the requirement's own order. */
export function differing(a: Record<string, string>, b: Record<string, string>): string[] {
  return [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => a[k] !== b[k]);
}

/** What's agreed now, by requirement. A file that can't be read agrees to nothing. */
export function loadAgreed(repo: string): Map<string, Agreed> {
  const all: Agreement[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(join(repo, AGREED_DIR)).filter((f) => f.endsWith(".json"));
  } catch {}
  for (const n of names) {
    try {
      const a = JSON.parse(readFileSync(join(repo, AGREED_DIR, n), "utf8")) as Agreement;
      if (a.kind === "requirement" && a.decision === "agreed" && a.subject && a.after && typeof a.at === "string") all.push(a);
    } catch {}
  }
  const out = new Map<string, Agreed>();
  for (const a of all.sort((x, y) => x.at.localeCompare(y.at))) {
    const now = out.get(a.subject) ?? { words: {}, flows: [], tests: {}, by: "", at: "" };
    for (const [k, v] of Object.entries(a.after)) {
      if (v === null) delete now.words[k];
      else now.words[k] = v;
    }
    out.set(a.subject, { words: now.words, flows: a.flows ?? [], tests: { ...now.tests, ...a.tests }, by: a.by, at: a.at });
  }
  return out;
}

/** `was`: the words agreed before there were records.
 * A person agrees to a requirement as it's written. Nothing is written when it says nothing new. */
export function agree(repo: string, r: Req, flows: string[], tests: Record<string, string> = {}, was: Record<string, string> = {}): string | null {
  const now = loadAgreed(repo).get(r.id);
  const words = wordsOf(r);
  const keys = differing(now?.words ?? {}, words);
  if (now && !keys.length && now.flows.join("\n") === flows.join("\n") && Object.entries(tests).every(([k, v]) => now.tests[k] === v)) return null;
  // always later than what it adds to, even on a clock that's behind
  const at = new Date(Math.max(Date.now(), now ? Date.parse(now.at) + 1 : 0)).toISOString();
  const a: Agreement = {
    kind: "requirement",
    subject: r.id,
    decision: "agreed",
    before: Object.fromEntries(keys.map((k) => [k, (now ? now.words : was)[k] ?? null])),
    after: Object.fromEntries(keys.map((k) => [k, words[k] ?? null])),
    flows,
    ...(Object.keys(tests).length ? { tests } : {}),
    by: gitlog.git(repo, ["config", "user.name"], false).trim() || "unknown",
    at,
  };
  const text = JSON.stringify(a, null, 2) + "\n";
  mkdirSync(join(repo, AGREED_DIR), { recursive: true });
  const path = join(AGREED_DIR, `${at.slice(0, 10)}-${r.id}-${createHash("sha1").update(text).digest("hex").slice(0, 6)}.json`);
  writeFileSync(join(repo, path), text);
  return path;
}

/** The coding agent a command is running under, when it says so in the environment. */
export function runningAgent(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.CLAUDECODE ? "Claude Code" : env.CURSOR_AGENT ? "Cursor" : env.GEMINI_CLI ? "Gemini CLI" : env.CODEX_SANDBOX ? "Codex" : null;
}
