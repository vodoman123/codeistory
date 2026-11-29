/**
 * Where bugs are most likely, from the index (#40): the targets `/codeistory:hunt` should try first.
 *
 * A ranking, not a verdict: each target comes with the facts that put it there, and the hunt skill counts a
 * finding only when a failing test proves it. Every input is a fact: past fixes (change map, else blame),
 * branch outcomes no test takes (coverage), public functions with no tests, callers, recent changes.
 */

import type { DB } from "./store.ts";
import { pathInApp, findApp } from "./views.ts";

export interface HuntTarget {
  id: string;
  path: string;
  name: string;
  start: number;
  end: number;
  score: number;
  reasons: string[];
}

export function huntTargets(db: DB, opts: { app?: string; limit?: number } = {}): HuntTarget[] {
  const hasMap = !!db.prepare("SELECT 1 FROM meta WHERE key = 'replay_head'").get();
  const lastTime = hasMap ? ((db.prepare("SELECT MAX(time) AS t FROM commits").get() as { t: number }).t ?? 0) : 0;
  const scope = opts.app ? findApp(db, opts.app) : null;
  const rows = db.prepare("SELECT id, path, name, start, end, tests, gaps, callers, fix_commits, exported FROM functions").all() as any[];
  const lin = db.prepare("SELECT lid FROM lineages WHERE fid = ? AND alive = 1");
  const fixEdits = db.prepare(
    `SELECT COUNT(*) AS n, MAX(c.time) AS last FROM fn_events e JOIN commits c USING (idx)
     WHERE e.lid = ? AND c.is_fix = 1 AND (e.changes LIKE '%"body"%' OR e.changes LIKE '%"signature"%')`,
  );
  const lastEdit = db.prepare(
    `SELECT MAX(c.time) AS t FROM fn_events e JOIN commits c USING (idx)
     WHERE e.lid = ? AND (e.changes LIKE '%"body"%' OR e.changes LIKE '%"added"%' OR e.changes LIKE '%"signature"%')`,
  );
  // A function's own lines: not those of functions nested inside it (a component's handlers are targets of their own).
  const nestedSpans = new Map<string, [number, number][]>();
  for (const r of rows) {
    const parent = r.id.replace(/\.[^.:]+$/, "");
    if (parent !== r.id && parent.includes("::")) nestedSpans.set(parent, [...(nestedSpans.get(parent) ?? []), [r.start, r.end]]);
  }
  const own = (id: string, line: number) => !(nestedSpans.get(id) ?? []).some(([a, b]) => line >= a && line <= b);
  const branchesAt = db.prepare("SELECT line, covered, total FROM branch_cov WHERE path = ? AND line BETWEEN ? AND ?");
  const out: HuntTarget[] = [];
  for (const r of rows) {
    if (scope && !pathInApp(scope.apps, scope.app, r.path)) continue;
    const reasons: string[] = [];
    let score = 0;
    let fixes = r.fix_commits as number;
    let recent = false;
    if (hasMap) {
      const l = lin.get(r.id) as { lid: number } | undefined;
      if (l) {
        fixes = (fixEdits.get(l.lid) as { n: number }).n;
        const t = (lastEdit.get(l.lid) as { t: number | null }).t;
        recent = !!t && lastTime - t < 90 * 86400;
      }
    }
    if (fixes) {
      score += 2 * Math.min(fixes, 5);
      reasons.push(`${fixes} past fix${fixes === 1 ? "" : "es"}`);
    }
    let untaken = 0;
    for (const b of branchesAt.all(r.path, r.start, r.end) as { line: number; covered: number; total: number }[]) if (own(r.id, b.line)) untaken += b.total - b.covered;
    if (untaken) {
      score += Math.min(untaken, 6);
      reasons.push(`${untaken} branch outcome${untaken === 1 ? "" : "s"} no test takes`);
    }
    const gaps: string[] = JSON.parse(r.gaps);
    if (gaps.includes("no-tests")) {
      score += 3;
      reasons.push("public, no tests");
    }
    if (r.callers >= 3) {
      score += Math.min(r.callers, 20) / 5;
      reasons.push(`${r.callers} callers`);
    }
    if (recent && (fixes || untaken || gaps.includes("no-tests"))) {
      score += 2;
      reasons.push("changed in the last 90 days");
    }
    if (r.end - r.start < 3 || !score) continue; // one-liners rarely hide bugs worth a test
    out.push({ id: r.id, path: r.path, name: r.name, start: r.start, end: r.end, score: Math.round(score * 10) / 10, reasons });
  }
  return out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, opts.limit ?? 10);
}

export function renderHunt(targets: HuntTarget[]): string {
  if (!targets.length) return "No targets: nothing in the index looks riskier than the rest (or the index is empty).";
  const w = Math.min(Math.max(...targets.map((t) => t.name.length + 2)), 40);
  const out = ["Where to hunt first (a ranking from facts, not a verdict):", ""];
  targets.forEach((t, i) => out.push(`${String(i + 1).padStart(2)}  ${(t.name + "()").padEnd(w)}  ${t.reasons.join(" · ")}\n    ${t.path}:${t.start}`));
  out.push("", "Run /codeistory:hunt in Claude Code: a finding counts only when a failing test proves it.");
  return out.join("\n");
}
