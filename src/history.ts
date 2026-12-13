/**
 * A requirement's history (#73): who agreed to what and when. Read from what's already kept: the commits to its
 * file (a change of status is an agreement, a draft, a change or a rejection; anything else an edit), the answers
 * that wrote its criteria, the notes it was sent back with, and the last build of it.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadReqs, parseReq } from "./reqs.ts";

export interface HistoryEvent {
  at: string; // ISO date or date-time
  kind: "drafted" | "agreed" | "changed" | "rejected" | "edited" | "answered" | "sent back" | "built";
  text: string;
  who: string | null;
  ref: string | null; // a commit
}

function git(repo: string, args: string[]): string {
  try {
    return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 24 });
  } catch {
    return "";
  }
}

const STATUS_EVENT: Record<string, HistoryEvent["kind"]> = { inferred: "drafted", proposed: "drafted", confirmed: "agreed", changed: "changed", rejected: "rejected" };
const STATUS_TEXT: Record<string, string> = { inferred: "Drafted from the code", proposed: "Proposed", confirmed: "Agreed", changed: "Changed: the code must follow", rejected: "Marked not intended" };

export function historyOf(repo: string, id: string, limit = 20): HistoryEvent[] {
  const r = loadReqs(repo).find((x) => x.id === id);
  if (!r) return [];
  const out: HistoryEvent[] = [];
  // commits, oldest first, so each one's status can be compared with the one before
  const log = git(repo, ["log", "--follow", "-n", String(limit), "--format=%x1e%H%x09%an%x09%aI%x09%s", "--name-only", "--", r.path]);
  const commits = log
    .split("\x1e")
    .filter((x) => x.trim())
    .map((x) => {
      const [head, ...files] = x.trim().split("\n");
      const [sha, who, at, subject] = head.split("\t");
      return { sha, who, at, subject, path: files.find((f) => f.trim())?.trim() ?? r.path };
    })
    .reverse();
  let prev: { status: string; criteria: string } | null = null;
  for (const c of commits) {
    const text = git(repo, ["show", `${c.sha}:${c.path}`]);
    let now: { status: string; criteria: string } | null = null;
    try {
      const p = parseReq(text, c.path);
      now = { status: p.status, criteria: p.criteria.map((x) => `${x.id} ${x.text}`).join("\n") };
    } catch {}
    if (!now) continue;
    const kind = !prev || prev.status !== now.status ? STATUS_EVENT[now.status] ?? "edited" : "edited";
    const what = kind === "edited" ? (prev && prev.criteria !== now.criteria ? "Criteria edited" : "Edited") : STATUS_TEXT[now.status] ?? now.status;
    out.push({ at: c.at, kind, text: `${what} · ${c.subject}`, who: c.who, ref: c.sha.slice(0, 7) });
    prev = now;
  }
  // sent back: kept in its notes, one line each
  for (const m of r.notes.matchAll(/Sent back on (\d{4}-\d{2}-\d{2}): (.+)/g)) out.push({ at: m[1], kind: "sent back", text: `Sent back: “${m[2].trim()}”`, who: null, ref: null });
  // answers that wrote its criteria
  try {
    const d = JSON.parse(readFileSync(join(repo, "reqs", "decisions.json"), "utf8")) as Record<string, { question: string; choice: string; criterion?: string; at: string }>;
    for (const x of Object.values(d)) if (x.criterion?.split("/")[0] === id) out.push({ at: x.at, kind: "answered", text: `${x.question} → ${x.choice}${x.criterion.includes("/") ? ` (${x.criterion.split("/")[1]})` : ""}`, who: null, ref: null });
  } catch {}
  // the last build of it
  try {
    const b = JSON.parse(readFileSync(join(repo, ".codeistory", "build.json"), "utf8"));
    if (b.req === id) out.push({ at: b.ended ?? b.started, kind: "built", text: `Built with Claude Code: ${b.status === "running" ? "running" : b.status}`, who: null, ref: null });
  } catch {}
  // newest first; events at the same moment keep the order they happened in, reversed
  return out.map((e, i) => ({ e, i })).sort((a, b) => b.e.at.localeCompare(a.e.at) || b.i - a.i).map((x) => x.e);
}
