/**
 * Share what models wrote, so a team pays for it once per change instead of once per person.
 *
 * `cis ai export` writes every result that's valid for the code as it is now (summaries, labels, charts,
 * journeys, findings…) to codeistory-ai.jsonl at the repo root, one per line and sorted, so it diffs well and can
 * be committed. `cis ai import`, and `cis index` when the file is there, read it back. Nothing is trusted on the
 * way in: each line goes through the same checks as a fresh result (citations, chart rules) against the code here,
 * and is dropped unless that code still hashes the same as the code it was made for.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { currentChart } from "./chart.ts";
import { PROMPTS, record, targetOf, type Kind } from "./infer.ts";
import type { DB } from "./store.ts";

export const SHARED_FILE = "codeistory-ai.jsonl";

interface Row {
  kind: Kind;
  target: string;
  content_hash: string;
  prompt_version: string;
  model: string;
  text: string;
  citations: string;
  confidence: number | null;
}

export function exportAI(repo: string, db: DB, file = join(repo, SHARED_FILE)): { written: number; skipped: number; file: string } {
  const rows = db.prepare("SELECT kind, target, content_hash, prompt_version, model, text, citations, confidence FROM inferences ORDER BY kind, target, id").all() as unknown as Row[];
  const out = new Map<string, object>();
  let skipped = 0;
  const hashes = new Map<string, string | null>();
  for (const r of rows) {
    let text = r.text;
    if (r.kind === "chart") {
      if (r.prompt_version !== PROMPTS.chart.version) {
        skipped++;
        continue;
      }
      const now = currentChart(repo, db, r.target, r.prompt_version);
      if (!now || now.text === undefined) {
        skipped++;
        continue;
      }
      // the newest valid chart for the entry, with its lines as they are now
      text = now.text;
    } else {
      const key = `${r.kind}\t${r.target}`;
      if (!hashes.has(key)) hashes.set(key, targetOf(db, r.kind, r.target, repo)?.hash ?? null);
      if (hashes.get(key) !== r.content_hash) {
        skipped++; // made for code that has changed since
        continue;
      }
    }
    const line = { kind: r.kind, target: r.target, hash: r.content_hash, version: r.prompt_version, model: r.model, text, citations: r.kind === "chart" ? [] : JSON.parse(r.citations || "[]"), ...(r.confidence != null ? { confidence: r.confidence } : {}) };
    // one line per result (a re-recorded chart replaces the older one for the same entry)
    out.set(r.kind === "chart" || r.kind === "journey" ? `${r.kind}\t${r.target}` : `${r.kind}\t${r.target}\t${r.content_hash}\t${text}`, line);
  }
  const lines = [...out.values()].map((l) => JSON.stringify(l)).sort();
  writeFileSync(file, lines.join("\n") + (lines.length ? "\n" : ""));
  return { written: lines.length, skipped, file };
}

export function importAI(repo: string, db: DB, file = join(repo, SHARED_FILE)): { imported: number; known: number; stale: number; rejected: number } | null {
  if (!existsSync(file)) return null;
  const res = { imported: 0, known: 0, stale: 0, rejected: 0 };
  const has = db.prepare("SELECT 1 FROM inferences WHERE kind = ? AND target = ? AND content_hash = ? AND prompt_version = ? AND text = ?");
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    if (!raw.trim()) continue;
    let l: { kind: Kind; target: string; hash: string; version: string; model: string; text: string; citations: any[]; confidence?: number };
    try {
      l = JSON.parse(raw);
    } catch {
      res.rejected++;
      continue;
    }
    if (!PROMPTS[l.kind]) {
      res.rejected++;
      continue;
    }
    if (has.get(l.kind, l.target, l.hash, l.version, l.text)) {
      res.known++;
      continue;
    }
    // the same checks as a fresh result, against this checkout, and only for the code it was made for
    const r = record(db, repo, { kind: l.kind, target: l.target, text: l.text, citations: l.citations ?? [], model: l.model, promptVersion: l.version, confidence: l.confidence, expectHash: l.hash });
    if (r.ok) res.imported++;
    else if (r.errors.some((e) => e.startsWith("stale"))) res.stale++;
    else res.rejected++;
  }
  return res;
}
