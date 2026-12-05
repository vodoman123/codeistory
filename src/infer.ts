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

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DB } from "./store.ts";
import { UserError } from "./store.ts";
import { chartDeps, chartFacts, chartHashNow, chartKey, checkChart, checkJourney, currentChart, journeyFacts, parseChart, pendingCharts, type Journey } from "./chart.ts";
import * as gitlog from "./gitlog.ts";

export type Kind = "summary" | "branch" | "step" | "chart" | "journey" | "finding" | "feature" | "module" | "why" | "doc" | "ticket";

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
  chart: {
    version: "chart-3",
    instructions:
      "Draw the flowchart a person would draw to explain what this entry point does, from the outline (numbered " +
      "lines; ▾ marks a function it calls, with fn=<id>). Two rules pull against each other, and both are checked:\n" +
      "CRITICAL PATH FIRST: the top level is what happens when everything goes right: steps in order, ending in an " +
      "end that isn't bad. No decisions, loops, failures or skips at the top: those are branches, and each goes in " +
      "the detail of the step it belongs to (\"Make sure the email is free\" holds the \"Already registered?\" check).\n" +
      "READABLE: at most 7 boxes on the top level and on every level below it. Labels are short plain " +
      "sentences under 60 characters with no code words (no function names, no parentheses): \"Check the password\", not " +
      "\"verify_password()\". A decision is a yes/no question. A box that stands for several steps gets \"detail\": " +
      "its own small chart, which opens when the reader clicks it.\n" +
      "COMPLETE: every decision and every return/throw in the entry's own code, and in every function your chart " +
      "goes into (any function whose lines you cite in a box), appears somewhere as a decision or an end, at some " +
      "level. A step citing a range does not count for the decisions inside it. Plumbing the reader doesn't need " +
      "(output format, progress messages, opening/closing connections, caching, imports) goes in \"hidden\" with its " +
      "line instead. To keep a function closed, cite only the line that calls it and set fn=<id>.\n" +
      "JSON text: {\"summary\": \"one sentence\", \"steps\": [node...], \"hidden\": [{\"what\", \"at\"}]} where node = " +
      "{\"k\": \"step\"|\"decision\"|\"loop\"|\"end\"|\"next\", \"text\", \"at\": \"path:line\" or \"path:start-end\"} " +
      "(next = skip to the next item of a loop, citing its continue/break), plus " +
      "\"yes\"/\"no\" for a decision, \"body\" for a loop, \"bad\": true for an end that's an error or refusal, " +
      "\"detail\": [node...] for the steps inside a box, and optionally \"fn\". A decision cites its if/switch line, an end " +
      "its return/throw line. codeistory rejects the chart with a list of what to fix.",
  },
  journey: {
    version: "journey-1",
    instructions:
      "Order this app's entry points into its critical path: the main journey a user (or the code, for a CLI) goes " +
      "through, start to finish, in 2-7 steps. Leave out admin, maintenance and secondary entry points. Each step " +
      "is a short plain sentence under 60 characters and names the entry point it opens. JSON text: " +
      "{\"summary\": \"what the app does, one sentence\", \"steps\": [{\"text\": \"Sign up\", \"entry\": \"POST /signup\"}]}; add " +
      "\"path\" to a step when two entry points share a label. No citations list is needed.",
  },
  step: {
    version: "step-1",
    instructions:
      "For each step listed, write a plain-English label for a flowchart box, under 10 words, that someone who " +
      "doesn't read code would understand. Say what happens and why it matters, not how: `const item = " +
      "session.get(Item, id)` → \"Look up the item in the database\"; `throw HTTPException(404)` → \"Stop: item not " +
      "found\"; `return Message(...)` → \"Confirm the item was deleted\". Cite the step's line.",
  },
  feature: {
    version: "feature-1",
    instructions:
      "Name the product feature this file belongs to, in one to three lowercase words a teammate would use " +
      "(\"payments\", \"auth\", \"event sync\"). Reuse a name already given to other files in the app when it fits, " +
      "listed in context.existing. Cite the lines that show it.",
  },
  module: {
    version: "module-1",
    instructions:
      "Explain in two or three plain sentences what this folder is for and how its files fit together, for someone new " +
      "to the codebase. Build it from the file summaries and features given; cite a line in each file you mention.",
  },
  ticket: {
    version: "ticket-1",
    instructions:
      "Match the ticket's acceptance criteria to the changed functions, both ways. Record each gap separately: " +
      "\"Beyond the ticket: <function> <what it does that the ticket doesn't ask for>\", citing the changed line with a quote; " +
      "\"Not addressed: <criterion>\", citing the ticket (path = the ticket key, e.g. #42) with a quote of the criterion. " +
      "Then one \"Covered: …\" line summarising what the change does deliver, citing the ticket. Phrase gaps as questions a " +
      "reviewer would ask, not verdicts.",
  },
  doc: {
    version: "doc-1",
    instructions:
      "This doc was last edited before the code it describes changed. Read what the doc claims and check each claim " +
      "against the code. Start your text with \"Contradicts:\" and say what the doc says versus what the code does, " +
      "quoting both: cite the doc line and the code line, each with a quote. If every claim still holds, start with " +
      "\"Consistent:\" and cite the doc line. Don't flag wording you'd merely improve.",
  },
  why: {
    version: "why-1",
    instructions:
      "This change's message says too little (\"update\", \"wip\"). From its diff, say in one sentence why the change was " +
      "made, as a teammate would put it in a PR title. Cite the changed lines your sentence rests on, in the files the commit touched.",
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
  /** Shared results (cis ai import): only accept it if the code still hashes the same as when it was made. */
  expectHash?: string;
}

const squash = (s: string) => s.replace(/\s+/g, "");

/** What an inference is about, and the hash of the content it was made for. */
interface Target {
  hash: string;
  name: string;
  scope: "function" | "file" | "folder" | "commit" | "doc" | "ticket" | "chart";
  ticketText?: string;
  docPath?: string;
  docLines?: [number, number];
  path?: string; // function and file targets
  start?: number;
  end?: number;
  files?: string[]; // folder targets: the source files under it
}

/** A folder's content hash: its source files and their blobs, so editing any file retires the summary. */
function folderFiles(db: DB, dir: string): { files: string[]; hash: string } {
  const prefix = dir.replace(/\/+$/, "");
  const rows = db
    .prepare("SELECT f.path, c.blob FROM files f JOIN file_cache c USING (path) WHERE f.is_test = 0 AND (f.path LIKE ? || '/%') ORDER BY f.path")
    .all(prefix) as { path: string; blob: string }[];
  return { files: rows.map((r) => r.path), hash: createHash("sha1").update(rows.map((r) => `${r.path}:${r.blob}`).join("\n")).digest("hex").slice(0, 16) };
}

export function targetOf(db: DB, kind: Kind, target: string, repo?: string): Target | null {
  if (kind === "journey") {
    const f = journeyFacts(db, target);
    return f ? { hash: f.hash, name: target, scope: "chart" } : null;
  }
  if (kind === "chart") {
    if (!repo) return null;
    const f = chartFacts(repo, db, target);
    return f ? { hash: f.hash, name: target, scope: "chart" } : null;
  }
  if (kind === "ticket") {
    // target "<ticket key>@<base sha>": the branch's change against its base, checked against one ticket
    const m = /^(.+)@([0-9a-f]{7,40})$/.exec(target);
    if (!m || !repo) return null;
    const tk = db.prepare("SELECT title, body FROM tickets WHERE key = ?").get(m[1]) as { title: string; body: string } | undefined;
    if (!tk) return null;
    const diff = gitlog.git(repo, ["diff", "--no-color", m[2]], false);
    const files = gitlog.git(repo, ["diff", "--name-only", m[2]], false).split("\n").filter(Boolean);
    const hash = createHash("sha1").update(`${tk.title}\n${tk.body}`).update(diff).digest("hex").slice(0, 16);
    return { hash, name: target, scope: "ticket", files, path: m[1], ticketText: `${tk.title}\n${tk.body ?? ""}` };
  }
  if (kind === "doc") {
    // target "<doc path>:<line>", one of the stale docs `cis docs` found
    const m = /^(.*):(\d+)$/.exec(target);
    if (!m) return null;
    const row = db.prepare("SELECT doc_path, doc_line, kind, fid FROM stale_docs WHERE doc_path = ? AND doc_line = ? AND fid IS NOT NULL").get(m[1], Number(m[2])) as
      | { doc_path: string; doc_line: number; kind: string; fid: string }
      | undefined;
    const fn = row ? functionRow(db, row.fid) : undefined;
    if (!row || !fn) return null;
    const lines = repo ? readLines(repo, row.doc_path) : null;
    const span = docSpan(lines ?? [], row.doc_line, row.kind);
    const text = (lines ?? []).slice(span[0] - 1, span[1]).join("\n");
    const hash = createHash("sha1").update(text).update(fn.body_hash).digest("hex").slice(0, 16);
    return { hash, name: target, scope: "doc", path: fn.path, start: fn.start, end: fn.end, docPath: row.doc_path, docLines: span };
  }
  if (kind === "why") {
    const row = db.prepare("SELECT sha FROM commits WHERE sha = ? OR sha LIKE ? || '%'").get(target, target) as { sha: string } | undefined;
    if (!row) return null;
    const files = repo ? gitlog.git(repo, ["show", "--name-only", "--format=", row.sha], false).split("\n").filter(Boolean) : [];
    return { hash: row.sha, name: row.sha.slice(0, 7), scope: "commit", files, path: row.sha };
  }
  if (kind === "feature") {
    const row = db.prepare("SELECT c.blob FROM file_cache c JOIN files f USING (path) WHERE c.path = ? AND f.is_test = 0").get(target) as { blob: string } | undefined;
    return row ? { hash: row.blob.slice(0, 16), name: target, scope: "file", path: target } : null;
  }
  if (kind === "module") {
    const { files, hash } = folderFiles(db, target);
    return files.length ? { hash, name: target, scope: "folder", files } : null;
  }
  const fn = functionRow(db, target.replace(/@\d+$/, ""));
  return fn ? { hash: fn.body_hash, name: `${fn.name}()`, scope: "function", path: fn.path, start: fn.start, end: fn.end } : null;
}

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
/** Store a model's result if it checks out. Recording changes what search knows, so it's marked for a rebuild. */
export function record(db: DB, repo: string, input: RecordInput): { ok: true; id: number } | { ok: false; errors: string[] } {
  const r = recordInner(db, repo, input);
  if (r.ok) db.prepare("INSERT OR REPLACE INTO meta VALUES ('search_stale', '1')").run();
  return r;
}

function recordInner(db: DB, repo: string, input: RecordInput): { ok: true; id: number } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const kind = input.kind;
  if (!PROMPTS[kind]) return { ok: false, errors: [`unknown kind '${kind}'`] };
  if (kind === "journey") {
    const f = journeyFacts(db, input.target);
    if (!f) return { ok: false, errors: [`no app '${input.target}' with entry points (targets look like app:<name>; see cis apps)`] };
    let j: Journey | null = null;
    try {
      j = JSON.parse(input.text);
    } catch {}
    if (!j) return { ok: false, errors: ['text must be the journey as JSON: {"summary": "...", "steps": [{"text", "entry"}]}'] };
    const errs = checkJourney(j, f);
    if (errs.length) return { ok: false, errors: errs };
    if (input.expectHash && input.expectHash !== f.hash) return { ok: false, errors: ["stale: the app's entry points have changed since it was made"] };
    const version = input.promptVersion ?? PROMPTS.journey.version;
    db.prepare("DELETE FROM inferences WHERE kind = 'journey' AND target = ? AND content_hash = ? AND prompt_version = ?").run(input.target, f.hash, version);
    const res = db
      .prepare("INSERT INTO inferences (kind, target, content_hash, prompt_version, model, text, citations, confidence, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run("journey", input.target, f.hash, version, input.model ?? "unknown", JSON.stringify(j), "[]", input.confidence ?? null, Math.floor(Date.now() / 1000));
    return { ok: true, id: Number(res.lastInsertRowid) };
  }
  if (kind === "chart") {
    // A drawn flowchart: its "at" fields are the citations, checked against the flow (chart.ts).
    const f = chartFacts(repo, db, input.target);
    if (!f) return { ok: false, errors: [`no entry point '${input.target}' (targets look like entry:<app>:<label>; see cis entries)`] };
    const chart = parseChart(input.text);
    if (!chart) return { ok: false, errors: ["text must be the chart as JSON: {\"steps\": [...], \"hidden\": [...]}"] };
    const errs = checkChart(chart, f);
    if (errs.length) return { ok: false, errors: errs };
    // Stored under the code it draws, not the whole flow: a change past a closed box doesn't make it stale.
    const deps = chartDeps(chart, f);
    const hash = chartHashNow(repo, db, input.target, deps);
    if (!hash) return { ok: false, errors: ["a function this chart draws isn't in the index (re-run `cis index`?)"] };
    if (input.expectHash && input.expectHash !== hash) return { ok: false, errors: ["stale: the code it draws has changed since it was made"] };
    const version = input.promptVersion ?? PROMPTS.chart.version;
    db.prepare("DELETE FROM inferences WHERE kind = 'chart' AND target = ? AND content_hash = ? AND prompt_version = ?").run(input.target, hash, version);
    const res = db
      .prepare("INSERT INTO inferences (kind, target, content_hash, prompt_version, model, text, citations, confidence, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .run("chart", input.target, hash, version, input.model ?? "unknown", JSON.stringify(chart), JSON.stringify(deps), input.confidence ?? null, Math.floor(Date.now() / 1000));
    return { ok: true, id: Number(res.lastInsertRowid) };
  }
  const lineStr = kind === "branch" || kind === "step" ? /@(\d+)$/.exec(input.target)?.[1] : undefined;
  const t = targetOf(db, kind, input.target, repo);
  if (!t) return { ok: false, errors: [`no ${kind === "feature" ? "source file" : kind === "module" ? "folder with source files" : "function"} '${input.target}' in the index (re-run \`cis index\`?)`] };
  if (input.expectHash && input.expectHash !== t.hash) return { ok: false, errors: ["stale: the code it describes has changed since it was made"] };
  if ((kind === "branch" || kind === "step") && !lineStr) errors.push(`a ${kind} label's target is '<function id>@<line>'`);
  if (!input.text.trim()) errors.push("text is empty");
  if (!input.citations?.length) errors.push("at least one citation is required");
  const cache = new Map<string, string[] | null>();
  for (const c of input.citations ?? []) {
    if (t.scope === "ticket" && c.path === t.path) {
      // the ticket itself: the quote must appear in its title or body
      if (!c.quote) errors.push(`citation ${c.path}: quote the ticket's words`);
      else if (!squash(t.ticketText!).includes(squash(c.quote))) errors.push(`citation ${c.path}: the quoted text isn't in the ticket`);
      continue;
    }
    // A commit's reason cites the files as that commit left them; everything else cites the working tree.
    if (!cache.has(c.path)) cache.set(c.path, t.scope === "commit" ? (gitlog.showFile(repo, t.hash, c.path)?.split("\n") ?? null) : readLines(repo, c.path));
    const lines = cache.get(c.path);
    if (!lines) {
      errors.push(`citation ${c.path}:${c.start}: no such file`);
      continue;
    }
    if (!(c.start >= 1 && c.end >= c.start && c.end <= lines.length)) {
      errors.push(`citation ${c.path}:${c.start}-${c.end}: outside the file (1-${lines.length})`);
      continue;
    }
    if (t.scope === "function" && kind !== "finding" && (c.path !== t.path || c.start < t.start! || c.end > t.end!)) {
      errors.push(`citation ${c.path}:${c.start}-${c.end}: outside ${t.name} (${t.path}:${t.start}-${t.end})`);
    }
    if (t.scope === "file" && c.path !== t.path) errors.push(`citation ${c.path}: a feature's citations are in ${t.path}`);
    if (t.scope === "folder" && !t.files!.includes(c.path)) errors.push(`citation ${c.path}: not a source file under ${t.name}`);
    if (t.scope === "commit" && !t.files!.includes(c.path)) errors.push(`citation ${c.path}: not a file commit ${t.name} changed`);
    if (t.scope === "ticket" && c.path !== t.path && !t.files!.includes(c.path)) errors.push(`citation ${c.path}: neither the ticket (${t.path}) nor a file this change touches`);
    if (t.scope === "doc") {
      const inDoc = c.path === t.docPath && c.start >= t.docLines![0] && c.end <= t.docLines![1];
      const inCode = c.path === t.path && c.start >= t.start! && c.end <= t.end!;
      if (!inDoc && !inCode) errors.push(`citation ${c.path}:${c.start}-${c.end}: neither the doc (${t.docPath}:${t.docLines![0]}-${t.docLines![1]}) nor the code (${t.path}:${t.start}-${t.end})`);
    }
    if (c.quote && !squash(lines.slice(c.start - 1, c.end).join("\n")).includes(squash(c.quote))) {
      errors.push(`citation ${c.path}:${c.start}-${c.end}: the quoted text isn't in those lines`);
    }
  }
  if ((kind === "branch" || kind === "step") && lineStr && !(input.citations ?? []).some((c) => c.start <= Number(lineStr) && c.end >= Number(lineStr))) {
    errors.push(`a ${kind} label must cite its ${kind === "branch" ? "decision" : "step"}'s line (${lineStr})`);
  }
  if (kind === "ticket" && !errors.length) {
    const tx = input.text.trim();
    const cites = input.citations ?? [];
    if (!/^(beyond the ticket|not addressed|covered):/i.test(tx)) errors.push('a ticket check starts with "Beyond the ticket:", "Not addressed:" or "Covered:"');
    if (/^beyond the ticket:/i.test(tx) && !cites.some((c) => c.path !== t.path && c.quote)) errors.push("beyond the ticket: cite the changed line, with a quote");
    if (/^(not addressed|covered):/i.test(tx) && !cites.some((c) => c.path === t.path && c.quote)) errors.push("cite the ticket's words, with a quote");
  }
  if (kind === "doc" && !errors.length) {
    const contradicts = /^contradicts:/i.test(input.text.trim());
    if (!contradicts && !/^consistent:/i.test(input.text.trim())) errors.push('a doc check starts with "Contradicts:" or "Consistent:"');
    const cites = input.citations ?? [];
    if (!cites.some((c) => c.path === t.docPath && c.quote)) errors.push("cite the doc line, with a quote");
    if (contradicts && !cites.some((c) => c.path === t.path && c.start >= t.start! && c.end <= t.end! && c.quote)) errors.push("a contradiction cites the code too, with a quote");
  }
  if (errors.length) return { ok: false, errors };
  const version = input.promptVersion ?? PROMPTS[kind].version;
  // One summary, label or feature per target and version (a new one replaces it); a function can have many findings.
  if (kind !== "finding" && kind !== "ticket") db.prepare("DELETE FROM inferences WHERE kind = ? AND target = ? AND content_hash = ? AND prompt_version = ?").run(kind, input.target, t.hash, version);
  else {
    const dup = db.prepare("SELECT id FROM inferences WHERE kind = ? AND target = ? AND content_hash = ? AND text = ?").get(kind, input.target, t.hash, input.text.trim()) as { id: number } | undefined;
    if (dup) return { ok: true, id: dup.id }; // the same finding again: already stored
  }
  const res = db
    .prepare("INSERT INTO inferences (kind, target, content_hash, prompt_version, model, text, citations, confidence, created_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(kind, input.target, t.hash, version, input.model ?? "unknown", input.text.trim(), JSON.stringify(input.citations), input.confidence ?? null, Math.floor(Date.now() / 1000));
  return { ok: true, id: Number(res.lastInsertRowid) };
}

/** The current inference of a kind for a target: only if it was made for the code as it is now. */
export function current(db: DB, kind: Kind, target: string, repo?: string): { text: string; model: string; citations: Citation[] } | null {
  if (kind === "chart") {
    if (!repo) return null;
    const c = currentChart(repo, db, target, PROMPTS.chart.version);
    return c ? { ...c, citations: [] } : null;
  }
  const t = targetOf(db, kind, target, repo);
  if (!t) return null;
  // A journey from older rules (a looser prompt version) doesn't count; charts are checked the same way above.
  const row = (kind === "journey"
    ? db.prepare("SELECT text, model, citations FROM inferences WHERE kind = ? AND target = ? AND content_hash = ? AND prompt_version = ? ORDER BY created_at DESC, id DESC LIMIT 1").get(kind, target, t.hash, PROMPTS[kind].version)
    : db.prepare("SELECT text, model, citations FROM inferences WHERE kind = ? AND target = ? AND content_hash = ? ORDER BY created_at DESC, id DESC LIMIT 1").get(kind, target, t.hash)) as
    | { text: string; model: string; citations: string }
    | undefined;
  return row ? { text: row.text, model: row.model, citations: JSON.parse(row.citations) } : null;
}

export interface Finding {
  id: number;
  target: string;
  text: string;
  confidence: number | null;
  model: string;
  citations: Citation[];
}

/** Review findings for a function, made for its code as it is now (#38). */
export function findings(db: DB, fid: string): Finding[] {
  const fn = functionRow(db, fid);
  if (!fn) return [];
  return (
    db
      .prepare("SELECT id, target, text, confidence, model, citations FROM inferences WHERE kind = 'finding' AND target = ? AND content_hash = ? ORDER BY confidence DESC, id")
      .all(fid, fn.body_hash) as any[]
  ).map((r) => ({ id: r.id, target: r.target, text: r.text, confidence: r.confidence, model: r.model, citations: JSON.parse(r.citations) }));
}

/** A ticket check's results for the change as it is now (#21). */
export function ticketChecks(db: DB, repo: string, key: string, base: string): { text: string; model: string }[] {
  const t = targetOf(db, "ticket", `${key}@${base}`, repo);
  if (!t) return [];
  return db.prepare("SELECT text, model FROM inferences WHERE kind = 'ticket' AND target = ? AND content_hash = ? ORDER BY id").all(`${key}@${base}`, t.hash) as { text: string; model: string }[];
}

/** Branch labels of a function, by decision line. */
export function branchLabels(db: DB, fid: string, kinds: string[] = ["branch"]): Map<number, string> {
  const fn = functionRow(db, fid);
  if (!fn) return new Map();
  const rows = db
    .prepare(`SELECT target, text FROM inferences WHERE kind IN (${kinds.map(() => "?").join(",")}) AND target LIKE ? AND content_hash = ? ORDER BY created_at, id`)
    .all(...kinds, `${fid}@%`, fn.body_hash) as { target: string; text: string }[];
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
export function pending(db: DB, repo: string, kind: Kind, opts: { app?: string; limit?: number; decisions?: (fid: string, kind?: string) => { line: number; condition: string }[] } = {}): { instructions: string; promptVersion: string; items: PendingItem[]; remaining: number; estimate: { targets: number; tokensApprox: number } } {
  if (kind === "finding") throw new UserError("findings come from a review (`/codeistory:review`), not from pending work");
  if (kind === "feature" || kind === "module") return pendingFiles(db, repo, kind, opts);
  if (kind === "why") return pendingWhy(db, repo, opts.limit ?? 20);
  if (kind === "journey") {
    const apps = (opts.app ? [{ name: opts.app }] : db.prepare("SELECT name FROM apps").all()) as { name: string }[];
    const items: any[] = [];
    for (const a of apps) {
      const target = `app:${a.name}`;
      if (current(db, "journey", target, repo)) continue;
      const entries = db.prepare("SELECT kind, label, path FROM entries WHERE app = ? ORDER BY kind, label").all(a.name) as { kind: string; label: string; path: string }[];
      if (entries.length < 2) continue;
      items.push({
        kind: "journey",
        target,
        entries: entries.map((e) => {
          const c = current(db, "chart", chartKey(db, a.name, e.label, e.path), repo);
          return { kind: e.kind, entry: e.label, path: e.path, does: c ? (JSON.parse(c.text).summary ?? null) : null };
        }),
      });
    }
    return { instructions: PROMPTS.journey.instructions, promptVersion: PROMPTS.journey.version, items, remaining: 0, estimate: { targets: items.length, tokensApprox: items.length * 1500 } };
  }
  if (kind === "chart") {
    const r = pendingCharts(repo, db, { app: opts.app, limit: opts.limit ?? 10 }, (t) => !!current(db, "chart", t, repo));
    const est = { targets: r.items.length + r.remaining, tokensApprox: r.items.reduce((s, i) => s + Math.ceil(i.outline.length / 3.5) + 900, 0) };
    return { instructions: PROMPTS.chart.instructions, promptVersion: PROMPTS.chart.version, items: r.items as any, remaining: r.remaining, estimate: est };
  }
  if (kind === "doc") return pendingDocs(db, repo, opts.limit ?? 20);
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
  const tickets = db.prepare(
    `SELECT DISTINCT t.key, t.title FROM fn_events e JOIN commits c USING (idx) JOIN lineages l USING (lid)
     JOIN change_tickets ct ON ct.sha = c.sha JOIN tickets t ON t.key = ct.key
     WHERE l.fid = ? AND t.title IS NOT NULL ORDER BY e.idx DESC LIMIT 6`,
  );
  const history = db.prepare(
    `SELECT c.subject FROM fn_events e JOIN commits c USING (idx) JOIN lineages l USING (lid)
     WHERE l.fid = ? AND e.changes NOT LIKE '%baseline%' ORDER BY e.idx DESC LIMIT 6`,
  );
  for (const r of rows) {
    const decisions = kind === "branch" || kind === "step" ? (opts.decisions?.(r.id, kind) ?? []) : undefined;
    if ((kind === "branch" || kind === "step") && !decisions?.length) continue; // nothing to label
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
        tickets: (tickets.all(r.id) as { key: string; title: string }[]).map((t) => `${t.key} ${t.title}`), // #19: the intent, in the tracker's words
      },
      decisions,
    });
  }
  return { instructions: PROMPTS[kind].instructions, promptVersion: PROMPTS[kind].version, items, remaining, estimate: estimate(items, remaining) };
}

/** A rough cost before a first pass: about 4 characters a token, plus a short answer per item. */
function estimate(items: PendingItem[], remaining: number) {
  const per = items.length ? items.reduce((s, i) => s + i.code.length / 4 + JSON.stringify(i.context).length / 4 + 150, 0) / items.length : 0;
  const total = items.length + remaining;
  return { targets: total, tokensApprox: Math.round(per * total) };
}

/** The lines of a doc to check: a doc comment whole; for Markdown, the paragraph around the line. */
function docSpan(lines: string[], line: number, kind: string): [number, number] {
  if (!lines.length) return [line, line];
  if (kind === "comment") {
    let end = line;
    while (end < lines.length && !/\*\/|"""|'{3}/.test(end === line ? lines[end - 1].slice(3) : lines[end - 1])) end++;
    return [line, Math.min(end, lines.length)];
  }
  let a = line;
  let b = line;
  while (a > 1 && lines[a - 2].trim() && a > line - 6) a--;
  while (b < lines.length && lines[b].trim() && b < line + 6) b++;
  return [a, b];
}

/** Stale docs (#17) whose claims haven't been checked against the code as it is now (#18). */
function pendingDocs(db: DB, repo: string, limit: number) {
  const rows = db.prepare("SELECT doc_path, doc_line, fid FROM stale_docs WHERE fid IS NOT NULL ORDER BY fn_time - doc_time DESC").all() as { doc_path: string; doc_line: number; fid: string }[];
  const items: PendingItem[] = [];
  let remaining = 0;
  for (const r of rows) {
    const target = `${r.doc_path}:${r.doc_line}`;
    if (current(db, "doc", target, repo)) continue;
    if (items.length >= limit) {
      remaining++;
      continue;
    }
    const t = targetOf(db, "doc", target, repo);
    const fn = functionRow(db, r.fid);
    const doc = readLines(repo, r.doc_path);
    const code = fn ? readLines(repo, fn.path) : null;
    if (!t || !fn || !doc || !code) continue;
    const num = (ls: string[], a: number, b: number) => ls.slice(a - 1, b).map((l, i) => `${String(a + i).padStart(5)}  ${l}`).join("\n");
    items.push({
      kind: "doc",
      target,
      path: r.doc_path,
      lines: t.docLines!,
      code: `${r.doc_path}\n${num(doc, t.docLines![0], t.docLines![1])}\n\n${fn.path} (${fn.name})\n${num(code, fn.start, Math.min(fn.end, fn.start + 149))}`,
      context: { function: fn.id, signature: fn.signature },
    });
  }
  return { instructions: PROMPTS.doc.instructions, promptVersion: PROMPTS.doc.version, items, remaining, estimate: estimate(items, remaining) };
}

/** Commits whose message says too little and that no ticket or PR explains (#11). */
function pendingWhy(db: DB, repo: string, limit: number) {
  // why.ts imports infer's tables only through the database, so a lazy require keeps the modules acyclic
  const items: PendingItem[] = [];
  const rows = db.prepare("SELECT sha, subject FROM commits WHERE idx > 0 ORDER BY idx DESC").all() as { sha: string; subject: string }[];
  const generic = /^(wip|update[sd]?|fix(es)?|changes?|misc|cleanup|clean ?up|tweaks?|stuff|minor|refactor|merge commit from fork|merge branch .*|\.|-+|[a-z]+)\s*(\(#\d+\))?$/i;
  let remaining = 0;
  for (const r of rows) {
    if (!(generic.test(r.subject.trim()) || r.subject.trim().length < 8)) continue;
    if (db.prepare("SELECT 1 FROM inferences WHERE kind = 'why' AND target = ?").get(r.sha)) continue;
    if (db.prepare("SELECT 1 FROM change_tickets WHERE sha = ?").get(r.sha)) continue;
    if (items.length >= limit) {
      remaining++;
      continue;
    }
    const files = gitlog.git(repo, ["show", "--name-only", "--format=", r.sha], false).split("\n").filter(Boolean);
    const diff = gitlog.git(repo, ["show", "--format=", "--unified=2", "--no-color", r.sha], false).slice(0, 8000);
    items.push({ kind: "why", target: r.sha, path: r.sha, lines: [1, 1], code: diff, context: { subject: r.subject, files } });
  }
  return { instructions: PROMPTS.why.instructions, promptVersion: PROMPTS.why.version, items, remaining, estimate: estimate(items, remaining) };
}

function appDir(db: DB, app?: string): string | null {
  if (!app) return null;
  const row = db.prepare("SELECT dir FROM apps WHERE name = ?").get(app) as { dir: string } | undefined;
  if (!row) throw new UserError(`no app named '${app}'`);
  return row.dir;
}

/** Features (per file) and module summaries (per folder), with the function summaries already written as context. */
function pendingFiles(db: DB, repo: string, kind: "feature" | "module", opts: { app?: string; limit?: number }) {
  const limit = opts.limit ?? 20;
  const dir = appDir(db, opts.app);
  const inApp = (p: string) => dir === null || dir === "" || p === dir || p.startsWith(dir + "/");
  const files = (db.prepare("SELECT path FROM files WHERE is_test = 0 ORDER BY path").all() as { path: string }[]).map((r) => r.path).filter(inApp);
  const summaries = (path: string) =>
    (db.prepare("SELECT id, name, start FROM functions WHERE path = ? ORDER BY start").all(path) as { id: string; name: string; start: number }[]).map((f) => ({
      function: f.name,
      line: f.start,
      summary: current(db, "summary", f.id)?.text ?? null,
    }));
  const items: PendingItem[] = [];
  let remaining = 0;
  if (kind === "feature") {
    const existing = [...new Set((db.prepare("SELECT text FROM inferences WHERE kind = 'feature'").all() as { text: string }[]).map((r) => r.text))].sort();
    for (const path of files) {
      if (current(db, "feature", path)) continue;
      if (items.length >= limit) {
        remaining++;
        continue;
      }
      const lines = readLines(repo, path) ?? [];
      const head = lines.slice(0, 60).map((l, i) => `${String(i + 1).padStart(5)}  ${l}`).join("\n");
      items.push({ kind, target: path, path, lines: [1, lines.length], code: head, context: { functions: summaries(path), existing } });
    }
  } else {
    const folders = new Map<string, number>();
    for (const p of files) {
      const parts = p.split("/");
      for (let i = 1; i < parts.length; i++) {
        const d = parts.slice(0, i).join("/");
        folders.set(d, (folders.get(d) ?? 0) + 1);
      }
    }
    for (const [d, n] of [...folders].sort((a, b) => b[1] - a[1])) {
      if (n < 2 || current(db, "module", d)) continue;
      if (items.length >= limit) {
        remaining++;
        continue;
      }
      const under = files.filter((p) => p.startsWith(d + "/"));
      items.push({
        kind,
        target: d,
        path: d,
        lines: [1, 1],
        code: "",
        context: {
          files: under.slice(0, 40).map((p) => ({ path: p, feature: current(db, "feature", p)?.text ?? null, functions: summaries(p).slice(0, 8) })),
        },
      });
    }
  }
  return { instructions: PROMPTS[kind].instructions, promptVersion: PROMPTS[kind].version, items, remaining, estimate: estimate(items, remaining) };
}
