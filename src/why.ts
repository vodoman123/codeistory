/**
 * Why each change happened (#11): one reason per change, from the most trusted source available.
 *
 *   ticket    the issue the change closes (after `cis tickets sync`)
 *   agent     the task a coding agent was given (commit trailers such as Co-Authored-By: Claude)
 *   decision  a decision record (ADR) changed in the same commit
 *   pr        the PR's title and description
 *   commit    the commit message, when it says more than "update"
 *   inferred  a model's draft, only when none of the above explains the change (through the plugin)
 *
 * Shown as the card's "Why" line, as a reason trail in `cis history`, and to agents through the MCP `why` tool.
 */

import * as gitlog from "./gitlog.ts";
import type { DB } from "./store.ts";

export type WhySource = "ticket" | "agent" | "decision" | "pr" | "commit" | "inferred";

export interface Why {
  sha: string;
  source: WhySource;
  text: string;
  ref?: string; // #42, PAY-7, docs/adr/0003-retries.md
  url?: string;
}

const GENERIC = /^(wip|update[sd]?|fix(es)?|changes?|misc|cleanup|clean ?up|tweaks?|stuff|minor|refactor|merge commit from fork|merge branch .*|merge remote-tracking branch .*|\.|-+|[a-z]+)\s*(\(#\d+\))?$/i;
const AGENT = /^(co-authored-by:\s*(claude|copilot|cursor|devin|codex|gemini|aider|github-actions\[bot\])|generated (with|by) .*(claude|copilot|cursor|codex|ai)\b)/im;
const ADR = /(^|\/)(adr|adrs|decisions?|architecture\/decisions?)\/[^/]+\.mdx?$/i;

export const isGeneric = (subject: string) => GENERIC.test(subject.trim()) || subject.trim().length < 8;

function firstParagraph(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .find((p) => p && !/^(co-authored-by|signed-off-by|generated with|🤖)/i.test(p)) ?? "";
}

const clip = (s: string, n = 160) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** The reason for one commit, from the most trusted source available. */
export function whyOf(repo: string, db: DB, sha: string): Why {
  const t = db
    .prepare(
      `SELECT ct.key, ct.how, t.title, t.body, t.url FROM change_tickets ct LEFT JOIN tickets t ON t.key = ct.key
       WHERE ct.sha = ? ORDER BY ct.how = 'closes' DESC, ct.how = 'issue' DESC, ct.how = 'key' DESC, ct.how = 'pr' DESC`,
    )
    .all(sha) as { key: string; how: string; title: string | null; body: string | null; url: string | null }[];
  const issue = t.find((x) => (x.how === "closes" || x.how === "issue") && x.title);
  if (issue) return { sha, source: "ticket", text: clip(issue.title!), ref: issue.key, url: issue.url ?? undefined };
  const key = t.find((x) => x.how === "key");

  const message = gitlog.git(repo, ["log", "-1", "--format=%B", sha], false);
  const subject = message.split("\n")[0].trim();
  const body = message.split("\n").slice(1).join("\n");
  if (AGENT.test(message)) {
    const task = firstParagraph(body) || subject;
    return { sha, source: "agent", text: clip(task), ref: key?.key };
  }
  const files = gitlog.git(repo, ["show", "--name-only", "--format=", sha], false).split("\n").filter(Boolean);
  const adr = files.find((f) => ADR.test(f));
  if (adr) {
    const title = (gitlog.showFile(repo, sha, adr) ?? "").split("\n").find((l) => l.startsWith("#"))?.replace(/^#+\s*/, "") ?? adr;
    return { sha, source: "decision", text: clip(title), ref: adr };
  }
  const pr = t.find((x) => x.how === "pr" && x.title);
  if (pr) {
    const desc = firstParagraph((pr.body ?? "").replace(/<!--[\s\S]*?-->/g, "")).trim();
    // A description that's only a heading or a bare reference ("#5223", "Fixes #12") adds nothing to the title.
    const useful = desc && !/^#+ /.test(desc) && !/^((fix(es)?|close[sd]?|resolve[sd]?|ref(s)?|see)\s*:?\s*)?#\d+[.,]?$/i.test(desc);
    return { sha, source: "pr", text: clip(useful ? `${pr.title}: ${desc}` : pr.title!), ref: pr.key, url: pr.url ?? undefined };
  }
  if (key) return { sha, source: "ticket", text: clip(subject), ref: key.key };
  const inferred = db.prepare("SELECT text FROM inferences WHERE kind = 'why' AND target = ? ORDER BY id DESC LIMIT 1").get(sha) as { text: string } | undefined;
  if (isGeneric(subject) && inferred) return { sha, source: "inferred", text: clip(inferred.text) };
  const para = firstParagraph(body);
  return { sha, source: "commit", text: clip(para && !isGeneric(subject) ? `${subject}: ${para}` : subject) };
}

export function whyLine(w: Why): string {
  return `${w.ref ? `${w.ref} ` : ""}${w.text} (${w.source === "inferred" ? "inferred" : w.source})`;
}

/** Commits on the change map whose only reason is a generic message: work for the model (`pending kind why`). */
export function genericCommits(repo: string, db: DB, limit = 20): { sha: string; subject: string; files: string[]; diff: string }[] {
  const rows = db.prepare("SELECT sha, subject FROM commits WHERE idx > 0 ORDER BY idx DESC").all() as { sha: string; subject: string }[];
  const out = [];
  for (const r of rows) {
    if (!isGeneric(r.subject)) continue;
    if (db.prepare("SELECT 1 FROM inferences WHERE kind = 'why' AND target = ?").get(r.sha)) continue;
    if (db.prepare("SELECT 1 FROM change_tickets WHERE sha = ?").get(r.sha)) continue;
    const files = gitlog.git(repo, ["show", "--name-only", "--format=", r.sha], false).split("\n").filter(Boolean);
    const diff = gitlog.git(repo, ["show", "--format=", "--unified=1", "--no-color", r.sha], false).slice(0, 6000);
    out.push({ sha: r.sha, subject: r.subject, files, diff });
    if (out.length >= limit) break;
  }
  return out;
}
