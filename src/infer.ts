/**
 * The inferred layer of the index (#37), written by a model through the plugin (#35) or an API key (#36).
 *
 * codeistory never calls a model on this path. It hands out work (`pending`): the functions that still need
 * a summary or branch labels, with their code and the facts the map already has. A model reads those and
 * hands back text with line citations (`record`). codeistory checks every citation itself, against the
 * file as it is, before storing anything; a claim whose citation fails is rejected, not stored.
 *
 * Inferences are keyed by the target's content hash, prompt version and model, so unchanged code is never
 * sent again, a rerun reads the cache, and a new prompt or model is a new, comparable run. Every view labels
 * them as inferred (docs/DESIGN.md).
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DB } from "./store.ts";
import { UserError } from "./store.ts";

export type Kind = "summary" | "branch" | "finding";

/** Instructions per kind, versioned: changing the words makes a new version, so old inferences don't pass as new. */
export const PROMPTS: Record<Kind, { version: string; instructions: string }> = {
  summary: {
    version: "summary-1",
    instructions:
      "Say in one or two plain sentences what this function does and why it exists, for a reviewer who hasn't read it. " +
      "Use the history (commit and PR subjects) when it explains the purpose. Cite the lines your sentence rests on. " +
      "Don't describe how (the flow view shows that); don't guess intent the code and history don't show.",
  },
  branch: {
    version: "branch-1",
    instructions:
      "For each decision listed, write a short plain-language label for the condition (under 8 words), e.g. " +
      "`!verifySignature(req)` → \"signature is invalid\". Describe the condition, not the action. Cite the decision's line.",
  },
  finding: {
    version: "finding-1",
    instructions:
      "Report likely bugs or risky spots in the changed code: what could go wrong, under what input, citing the exact lines. " +
      "Only findings you'd defend to the author; none is a fine answer.",
  },
};

export interface Citation {
  path: string;
  start: number;
  end: number;
  quote?: string; // text that must appear in those lines (whitespace-insensitive)
}

export interface RecordInput {
  kind: Kind;
  target: string; // function id; for branch labels, "<function id>@<line>"
  text: string;
  citations: Citation[];
  model?: string;
  promptVersion?: string;
  confidence?: number; // findings only, 0..1
}

const squash = (s: string) => s.replace(/\s+/g, "");

function functionRow(db: DB, fid: string) {
  return db.prepare("SELECT id, path, name, start, end, body_hash, signature, tests, callees, gaps FROM functions WHERE id = ?").get(fid) as
    | { id: string; path: string; name: string; start: number; end: number; body_hash: string; signature: string; tests: string; callees: string; gaps: string }
    | undefined;
}

function readLines(repo: string, path: string): string[] | null {
  const full = join(repo, path);
  return existsSync(full) ? readFileSync(full, "utf8").split("\n") : null;
}

/** Store one inference after checking its target and every citation. */
export function record(db: DB, repo: string, input: RecordInput): { ok: true; id: number } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const kind = input.kind;
  if (!PROMPTS[kind]) return { ok: false, errors: [`unknown kind '${kind}'`] };
  const [fid, lineStr] = kind === "branch" ? [input.target.replace(/@\d+$/, ""), /@(\d+)$/.exec(input.target)?.[1]] : [input.target, undefined];
  const fn = functionRow(db, fid);
  if (!fn) return { ok: false, errors: [`no function '${fid}' in the index (re-run \`cis index\`?)`] };
  if (kind === "branch" && !lineStr) errors.push("a branch label's target is '<function id>@<line>'");
  if (!input.text.trim()) errors.push("text is empty");
  if (!input.citations?.length) errors.push("at least one citation is required");
  const cache = new Map<string, string[] | null>();
  for (const c of input.citations ?? []) {
    if (!cache.has(c.path)) cache.set(c.path, readLines(repo, c.path));
    const lines = cache.get(c.path);
    if (!lines) {
      errors.push(`citation ${c.path}:${c.start}: no such file`);
      continue;
    }
    if (!(c.start >= 1 && c.end >= c.start && c.end <= lines.length)) {
      errors.push(`citation ${c.path}:${c.start}-${c.end}: outside the file (1-${lines.length})`);
      continue;
    }
    if (kind !== "finding" && (c.path !== fn.path || c.start < fn.start || c.end > fn.end)) {
      errors.push(`citation ${c.path}:${c.start}-${c.end}: outside ${fn.name}() (${fn.path}:${fn.start}-${fn.end})`);
    }
    if (c.quote && !squash(lines.slice(c.start - 1, c.end).join("\n")).includes(squash(c.quote))) {
      errors.push(`citation ${c.path}:${c.start}-${c.end}: the quoted text isn't in those lines`);
    }
  }
  if (kind === "branch" && lineStr && !(input.citations ?? []).some((c) => c.start <= Number(lineStr) && c.end >= Number(lineStr))) {
    errors.push(`a branch label must cite its decision's line (${lineStr})`);
  }
  if (errors.length) return { ok: false, errors };
  const version = input.promptVersion ?? PROMPTS[kind].version;
  db.prepare("DELETE FROM inferences WHERE kind = ? AND target = ? AND content_hash = ? AND prompt_version = ?").run(kind, input.target, fn.body_hash, version);
  const res = db
    .prepare("INSERT INTO inferences (kind, target, content_hash, prompt_version, model, text, citations, confidence, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(kind, input.target, fn.body_hash, version, input.model ?? "unknown", input.text.trim(), JSON.stringify(input.citations), input.confidence ?? null, Math.floor(Date.now() / 1000));
  return { ok: true, id: Number(res.lastInsertRowid) };
}

/** The current inference of a kind for a target: only if it was made for the code as it is now. */
export function current(db: DB, kind: Kind, target: string): { text: string; model: string; citations: Citation[] } | null {
  const fid = target.replace(/@\d+$/, "");
  const fn = functionRow(db, fid);
  if (!fn) return null;
  const row = db
    .prepare("SELECT text, model, citations FROM inferences WHERE kind = ? AND target = ? AND content_hash = ? ORDER BY created_at DESC, id DESC LIMIT 1")
    .get(kind, target, fn.body_hash) as { text: string; model: string; citations: string } | undefined;
  return row ? { text: row.text, model: row.model, citations: JSON.parse(row.citations) } : null;
}

/** Branch labels of a function, by decision line. */
export function branchLabels(db: DB, fid: string): Map<number, string> {
  const fn = functionRow(db, fid);
  if (!fn) return new Map();
  const rows = db
    .prepare("SELECT target, text FROM inferences WHERE kind = 'branch' AND target LIKE ? AND content_hash = ? ORDER BY created_at, id")
    .all(`${fid}@%`, fn.body_hash) as { target: string; text: string }[];
  return new Map(rows.map((r) => [Number(/@(\d+)$/.exec(r.target)![1]), r.text]));
}

export interface PendingItem {
  kind: Kind;
  target: string;
  path: string;
  lines: [number, number];
  code: string; // numbered source lines, for citing
  context: Record<string, unknown>; // facts from the map: signature, tests, callees, gaps, history
  decisions?: { line: number; condition: string }[]; // branch labels: the decisions to label
}

/** Work a model should do next: targets with no inference for their current content, most-used first. */
export function pending(db: DB, repo: string, kind: Kind, opts: { app?: string; limit?: number; decisions?: (fid: string) => { line: number; condition: string }[] } = {}): { instructions: string; promptVersion: string; items: PendingItem[]; remaining: number } {
  if (kind === "finding") throw new UserError("findings come from a review (`/codeistory:review`), not from pending work");
  const limit = opts.limit ?? 20;
  let rows = db
    .prepare(
      `SELECT f.id, f.path, f.name, f.start, f.end, f.signature, f.tests, f.callees, f.gaps, f.callers, f.body_hash FROM functions f
       WHERE NOT EXISTS (SELECT 1 FROM inferences i WHERE i.kind = ? AND (i.target = f.id OR i.target LIKE f.id || '@%')
                         AND i.content_hash = f.body_hash AND i.prompt_version = ?)
       ORDER BY f.callers DESC, (f.end - f.start) DESC, f.id`,
    )
    .all(kind, PROMPTS[kind].version) as any[];
  if (opts.app) {
    const app = db.prepare("SELECT dir FROM apps WHERE name = ?").get(opts.app) as { dir: string } | undefined;
    if (!app) throw new UserError(`no app named '${opts.app}'`);
    rows = rows.filter((r) => app.dir === "" || r.path === app.dir || r.path.startsWith(app.dir + "/"));
  }
  const items: PendingItem[] = [];
  let remaining = 0;
  const history = db.prepare(
    `SELECT c.subject FROM fn_events e JOIN commits c USING (idx) JOIN lineages l USING (lid)
     WHERE l.fid = ? AND e.changes NOT LIKE '%baseline%' ORDER BY e.idx DESC LIMIT 6`,
  );
  for (const r of rows) {
    const decisions = kind === "branch" ? (opts.decisions?.(r.id) ?? []) : undefined;
    if (kind === "branch" && !decisions?.length) continue; // nothing to label
    if (items.length >= limit) {
      remaining++;
      continue;
    }
    const lines = readLines(repo, r.path);
    if (!lines) continue;
    const end = Math.min(r.end, r.start + 199);
    const code = lines.slice(r.start - 1, end).map((l, i) => `${String(r.start + i).padStart(5)}  ${l}`).join("\n");
    items.push({
      kind,
      target: r.id,
      path: r.path,
      lines: [r.start, r.end],
      code,
      context: {
        signature: r.signature,
        tests: JSON.parse(r.tests),
        calls: (JSON.parse(r.callees) as string[]).slice(0, 12),
        callers: r.callers,
        gaps: JSON.parse(r.gaps),
        history: (history.all(r.id) as { subject: string }[]).map((h) => h.subject),
      },
      decisions,
    });
  }
  return { instructions: PROMPTS[kind].instructions, promptVersion: PROMPTS[kind].version, items, remaining };
}
