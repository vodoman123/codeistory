/**
 * `cis view`: the codebase as a picture, one local HTML file (#27 map, #34 flows).
 *
 * Everything the page shows is computed here from the index and embedded as JSON: per app, its files with
 * size and health, their functions with any inferred summaries and features, and the end-to-end flow of each
 * entry point with health marks on every step. The page itself (viewer-page.ts) only lays it out. No server,
 * nothing fetched: the file works offline and shows exactly what `cis map` and `cis flow` show.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { e2eFlow, type E2E, type Expanded, type FlowStart, type Target } from "./e2e.ts";
import type { Step } from "./flow.ts";
import { current } from "./infer.ts";
import { initParsers } from "./parse.ts";
import type { DB } from "./store.ts";
import { getMeta, UserError } from "./store.ts";
import { PAGE } from "./viewer-page.ts";
import * as views from "./views.ts";

export interface ViewOptions {
  app?: string; // only this app (large monorepos); default: every app, flows for each
  flowsPerApp?: number;
  depth?: number;
}

interface ViewFile {
  path: string;
  lines: number;
  functions: number;
  untested: number;
  undocumented: number;
  coverage: number | null;
  commits: number;
  fixes: number;
  score: number;
  feature: string | null;
  fns: { id: string; name: string; start: number; end: number; tests: number; gaps: string[]; callers: number; summary: string | null; changes: number | null }[];
}

/** Bake health marks into a flow's steps so the page can show them without the index. */
function annotate(e: E2E) {
  const o = e.overlay;
  if (!o) return;
  const seen = new Set<Expanded>();
  const walkFlow = (f: Expanded) => {
    if (seen.has(f)) return;
    seen.add(f);
    o.noteDecisions(f.path, f.steps);
    const walk = (steps: Step[]) => {
      for (const s of steps) {
        const x = s as Step & { health?: string[]; arms?: Record<string, string>; targets?: Target[] };
        const marks = o.stepMarks(f.path, s).trim();
        if (marks) x.health = marks.split(/\s{2,}/);
        if (s.k === "if") {
          const then = o.armMark(f.path, s, "then").trim();
          const els = s.else ? o.armMark(f.path, s, "else").trim() : ""; // only arms the page shows count
          if (then || els) x.arms = { ...(then ? { then } : {}), ...(els ? { else: els } : {}) };
        }
        if (s.k === "switch") {
          const arms: Record<string, string> = {};
          s.cases.forEach((_, i) => {
            const m = o.armMark(f.path, s, i).trim();
            if (m) arms[i] = m;
          });
          if (Object.keys(arms).length) x.arms = arms;
        }
        for (const t of x.targets ?? []) if (t.flow) walkFlow(t.flow);
        const bodies =
          s.k === "if" ? [s.then, s.else ?? []] : s.k === "switch" ? s.cases.map((c) => c.body) : s.k === "loop" || s.k === "returnsFn" ? [s.body] : s.k === "try" ? [s.body, s.catch?.body ?? [], s.finally ?? []] : [];
        for (const b of bodies) walk(b);
      }
    };
    walk(f.steps);
  };
  walkFlow(e.root);
}

export async function buildView(repo: string, db: DB, opts: ViewOptions = {}): Promise<{ html: string; apps: number; files: number; flows: number }> {
  await initParsers();
  const meta = getMeta(db);
  let apps = views.appRows(db);
  if (opts.app) apps = [views.findApp(db, opts.app).app];
  if (!apps.length) throw new UserError("the index has no apps yet: run `cis index` first");
  const fnRows = db.prepare("SELECT id, name, start, end, tests, gaps, callers FROM functions WHERE path = ? ORDER BY start");
  const lineage = db.prepare("SELECT lid FROM lineages WHERE fid = ? AND alive = 1");
  const edits = db.prepare(
    `SELECT COUNT(*) AS n FROM fn_events WHERE lid = ? AND (changes LIKE '%"body"%' OR changes LIKE '%"added"%' OR changes LIKE '%"signature"%')`,
  );
  const hasMap = !!meta.replay_head;
  let fileCount = 0;
  let flowCount = 0;
  const data = [];
  for (const app of apps) {
    const rows = views.fileRows(db, "", app.name);
    const files: ViewFile[] = rows.map((r) => {
      const fns = (fnRows.all(r.path) as any[]).map((f) => {
        const lid = hasMap ? (lineage.get(f.id) as { lid: number } | undefined)?.lid : undefined;
        return {
          id: f.id,
          name: f.name,
          start: f.start,
          end: f.end,
          tests: JSON.parse(f.tests).length,
          gaps: JSON.parse(f.gaps),
          callers: f.callers,
          summary: current(db, "summary", f.id)?.text ?? null,
          changes: lid ? (edits.get(lid) as { n: number }).n : null,
        };
      });
      const lines = (db.prepare("SELECT lines FROM files WHERE path = ?").get(r.path) as { lines: number } | undefined)?.lines ?? 0;
      return {
        path: r.path, lines: Math.max(lines, 1), functions: r.functions, untested: r.untested, undocumented: r.undocumented,
        coverage: r.coverage, commits: r.commits, fixes: r.fixCommits, score: r.score, feature: r.feature, fns,
      };
    });
    fileCount += files.length;
    const entries = views.entryRows(db, app.name).slice(0, opts.flowsPerApp ?? 60);
    const flows = [];
    for (const e of entries) {
      const f = await e2eFlow(repo, db, e as FlowStart, opts.depth ?? 3, 120);
      if (!f) continue;
      annotate(f);
      const { overlay, ...rest } = f;
      flows.push({ ...rest, health: overlay?.stats ?? null });
      flowCount++;
    }
    data.push({
      name: app.name,
      dir: app.dir,
      kind: app.kind,
      dependsOn: app.dependsOn,
      summary: app.dir ? (current(db, "module", app.dir)?.text ?? null) : null,
      files,
      entries: entries.map((e) => ({ kind: e.kind, label: e.label, path: e.path, line: e.line, tests: e.tests })),
      flows,
    });
  }
  const payload = {
    repo: meta.repo?.split("/").pop() ?? "repo",
    head: (meta.head ?? "").slice(0, 7),
    indexed: meta.indexed_at ? new Date(Number(meta.indexed_at) * 1000).toISOString().slice(0, 16).replace("T", " ") : "",
    changeMap: !!meta.replay_head,
    coverage: JSON.parse(meta.coverage_reports ?? "[]").length > 0,
    apps: data,
  };
  // </script> inside the JSON would end the script tag early; escape it.
  const json = JSON.stringify(payload).replace(/</g, "\\u003c");
  return { html: PAGE.replace("__DATA__", json).replace("__TITLE__", `${payload.repo} · codeistory`), apps: data.length, files: fileCount, flows: flowCount };
}

export function writeView(repo: string, html: string): string {
  const path = join(repo, ".codeistory", "view.html");
  writeFileSync(path, html);
  return path;
}
