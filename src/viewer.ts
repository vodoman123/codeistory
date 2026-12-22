/**
 * `cis view`: the codebase as a picture, one local HTML file (#27 map, #34 flows).
 *
 * Everything the page shows is computed here from the index and embedded as JSON: per app, its files with
 * size and health, their functions with any inferred summaries and features, and the end-to-end flow of each
 * entry point with health marks on every step. The page itself (viewer-page.ts) only lays it out. No server,
 * nothing fetched: the file works offline and shows exactly what `cis map` and `cis flow` show.
 */

import { createHash } from "node:crypto";
import { chartKey, parseChart } from "./chart.ts";
import * as searchMod from "./search.ts";
import { globalHandlers, readinessOfFlow, reconcileFailures, type GlobalHandler } from "./readiness.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { e2eFlow, type E2E, type Expanded, type FlowStart, type Target } from "./e2e.ts";
import type { Step } from "./flow.ts";
import { current } from "./infer.ts";
import { initParsers } from "./parse.ts";
import type { DB } from "./store.ts";
import { getMeta, UserError } from "./store.ts";
import { PAGE } from "./viewer-page.ts";
import { loadShots } from "./shots.ts";
import { buildCard, renderCard } from "./card.ts";
import { trend } from "./trend.ts";
import * as views from "./views.ts";

export interface ViewOptions {
  app?: string; // only this app (large monorepos); default: every app, flows for each
  flowsPerApp?: number;
  depth?: number;
  weeks?: number; // how far back each file's history of open gaps goes (default 104)
  marks?: number; // commits marked on the timeline, with their cards (default 20)
}

/**
 * History (#28), computed once per repo: the weekly series of every file and folder, and the
 * commits that opened or closed the most gaps (with their cards). Each app then takes its own files and the
 * marked commits that touched them: a file's panel charts its open gaps week by week, and the Files view lists
 * the marked commits.
 */
async function repoTimeline(repo: string, db: DB, weeks: number, marks: number) {
  if (!db.prepare("SELECT 1 FROM meta WHERE key = 'replay_head'").get()) return null;
  let t;
  try {
    t = trend(db, { every: "week" });
  } catch {
    return null;
  }
  const from = Math.max(0, t.periods.length - weeks);
  const periods = t.periods.slice(from);
  const first = Date.parse(periods[0]) / 1000 - 7 * 86400;
  const lastGaps = new Map<number, number>();
  const delta = new Map<number, { opened: number; closed: number; paths: Set<string> }>();
  for (const e of db.prepare("SELECT lid, idx, fid, changes, gaps FROM fn_events ORDER BY idx, lid").all() as { lid: number; idx: number; fid: string; changes: string; gaps: string }[]) {
    const now = e.changes.includes('"removed"') ? 0 : (JSON.parse(e.gaps) as string[]).length;
    const before = lastGaps.get(e.lid) ?? 0;
    lastGaps.set(e.lid, now);
    if (e.changes.includes('"baseline"') || now === before) continue;
    const d = delta.get(e.idx) ?? { opened: 0, closed: 0, paths: new Set<string>() };
    if (now > before) d.opened += now - before;
    else d.closed += before - now;
    d.paths.add(e.fid.split("::")[0]);
    delta.set(e.idx, d);
  }
  const commitRow = db.prepare("SELECT sha, time, subject FROM commits WHERE idx = ?");
  const top = [...delta]
    .map(([idx, d]) => ({ idx, ...d, ...(commitRow.get(idx) as { sha: string; time: number; subject: string }) }))
    .filter((c) => c.time >= first && c.idx > 0)
    .sort((a, b) => b.opened + b.closed - (a.opened + a.closed))
    .slice(0, marks);
  const marked = [];
  for (const c of top) {
    let card = "";
    try {
      card = renderCard(await buildCard(repo, { base: `${c.sha}^`, head: c.sha, baseRef: `${c.sha.slice(0, 7)}^`, headRef: c.sha.slice(0, 7) }));
    } catch {
      card = "(no card: the commit's parent isn't available)";
    }
    marked.push({ sha: c.sha.slice(0, 7), date: new Date(c.time * 1000).toISOString().slice(0, 10), subject: c.subject, opened: c.opened, closed: c.closed, card, paths: c.paths });
  }
  return {
    periods,
    seriesOf: (path: string) => (t.series[path] ? t.series[path].slice(from).map((p) => [p.functions, p.untested, p.gaps]) : periods.map(() => [0, 0, 0])),
    marks: marked,
  };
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
  const tl = await repoTimeline(repo, db, opts.weeks ?? 104, opts.marks ?? 20);
  // screenshots and API responses from `cis shots` (#60), found by app, label and file
  const shotOf = new Map(loadShots(repo).map((s) => [`${s.app}\t${s.label}\t${s.path}`, s]));
  let fileCount = 0;
  let flowCount = 0;
  const data = [];
  let handlersCache: GlobalHandler[] | undefined;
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
    // A page with every entry of a big app would be huge: keep 60, but never drop one that's on the app's critical
    // path or has a drawn chart; those are the ones a reader opens.
    const all = views.entryRows(db, app.name);
    const journey = current(db, "journey", `app:${app.name}`, repo);
    const onPath = new Set<string>(journey ? (JSON.parse(journey.text).steps ?? []).map((st: { entry: string }) => st.entry) : []);
    const charted = new Set((db.prepare("SELECT DISTINCT target FROM inferences WHERE kind = 'chart'").all() as { target: string }[]).map((r) => r.target));
    const keep = (e: (typeof all)[number]) => onPath.has(e.label) || charted.has(chartKey(db, e.app, e.label, e.path));
    const first = all.filter(keep);
    const entries = [...first, ...all.filter((e) => !keep(e)).slice(0, Math.max(0, (opts.flowsPerApp ?? 60) - first.length))];
    const handlers = (handlersCache ??= globalHandlers(repo, db));
    const covRows = db.prepare("SELECT line, hits FROM line_cov WHERE path = ? AND line BETWEEN ? AND ?");
    const flows = [];
    for (const e of entries) {
      const f = await e2eFlow(repo, db, e as FlowStart, opts.depth ?? 3, 120);
      if (!f) continue;
      annotate(f);
      const { overlay, ...rest } = f;
      // a model-drawn chart for this entry (inference kind "chart"), when one exists for the code as it is now
      const key = chartKey(db, e.app, e.label, e.path);
      const drawn = current(db, "chart", key, repo);
      // production readiness (Stage 5): failures and where they're reported, signals, tested functions
      const rd = readinessOfFlow(db, f, e.kind, handlers);
      reconcileFailures(repo, db, rd.failures); // the tiles say what the questions say
      // With a coverage report: which lines on the flow tests ran, per file ("12": hits). Marks a chart box
      // "never run by tests" precisely, instead of from test links.
      const cov: Record<string, Record<number, number>> = {};
      for (const fn of rd.fns) {
        for (const row of covRows.all(fn.path, fn.start, fn.end) as { line: number; hits: number }[]) (cov[fn.path] ??= {})[row.line] = row.hits;
      }
      const readiness = {
        failures: rd.failures.map((x) => ({ at: x.at, what: x.what.slice(0, 80), observed: x.observed, expected: x.expected, swallowedAt: x.swallowedAt, local: x.handledLocally })),
        success: rd.successSignal,
        tested: rd.tested,
        spots: rd.spots,
        fns: rd.fns,
        cov: Object.keys(cov).length ? cov : null,
      };
      const sh = shotOf.get(`${e.app}\t${e.label}\t${e.path}`);
      const shot = sh
        ? { kind: sh.kind, image: sh.image ? `shots/${sh.image}` : null, ok: sh.ok, status: sh.status, ms: sh.ms, url: sh.url, title: sh.title ?? null, finalUrl: sh.finalUrl ?? null, console: sh.console ?? [], note: sh.note ?? null, body: sh.body ? sh.body.slice(0, 2500) : null, at: sh.at, signedIn: !!sh.signedIn, source: sh.source ?? "browser", gallery: (sh.gallery ?? []).map((g) => ({ image: `shots/${g.image}`, name: g.name, at: g.at, test: g.test ?? null })) }
        : null;
      flows.push({ ...rest, url: (e as { url?: string | null }).url ?? null, key, readiness, health: overlay?.stats ?? null, chart: drawn ? { ...parseChart(drawn.text), model: drawn.model } : null, shot });
      flowCount++;
    }
    data.push({
      timeline: tl
        ? {
            periods: tl.periods,
            series: Object.fromEntries(files.map((f) => [f.path, tl.seriesOf(f.path)])),
            marks: tl.marks.filter((m) => files.some((f) => m.paths.has(f.path))).map(({ paths, ...m }) => m),
          }
        : null,
      name: app.name,
      dir: app.dir,
      kind: app.kind,
      dependsOn: app.dependsOn,
      summary: app.dir ? (current(db, "module", app.dir)?.text ?? null) : null,
      files,
      entries: entries.map((e) => ({ kind: e.kind, label: e.label, path: e.path, line: e.line, tests: e.tests, url: e.url ?? null })),
      flows,
      // the app's critical path across its entry points, if a model has ordered them (inference kind "journey")
      journey: (() => {
        const j = current(db, "journey", `app:${app.name}`, repo);
        return j ? { ...JSON.parse(j.text), model: j.model } : null;
      })(),
    });
  }
  // Requirements (#62): what people agreed the code should do, and the evidence that it does
  let reqData: unknown = null;
  {
    const { coverage, loadReqs } = await import("./reqs.ts");
    if (loadReqs(repo).length) {
      const cov = coverage(repo, db);
      reqData = cov;
      const byFlow = new Map<string, string[]>();
      for (const f of cov.flows) byFlow.set(`${f.app}\t${f.label}\t${f.path}`, f.reqs);
      for (const a of data as any[]) for (const f of a.flows) f.reqs = byFlow.get(`${f.entry.app}\t${f.entry.label}\t${f.entry.path}`) ?? [];
    }
  }
  const payload = {
    repo: meta.repo?.split("/").pop() ?? "repo",
    head: (meta.head ?? "").slice(0, 7),
    indexed: meta.indexed_at ? new Date(Number(meta.indexed_at) * 1000).toISOString().slice(0, 16).replace("T", " ") : "",
    changeMap: !!meta.replay_head,
    coverage: JSON.parse(meta.coverage_reports ?? "[]").length > 0,
    apps: data,
    reqs: reqData,
    // trackers requirements come from, and the last sync (#63)
    sources: await (async () => {
      // the trackers in codeistory.reqs.json, else the ones found for this repo (#65)
      const { sourcesOf, lastSync } = await import("./trackers.ts");
      const cfg = sourcesOf(repo);
      const what = (x: (typeof cfg.sources)[number]) => x.repo ?? x.project ?? x.team ?? x.jql ?? x.query ?? (x.labels ?? []).join(", ");
      const missing = cfg.found.filter((d) => !d.ready).map((d) => ({ type: d.source.type, why: d.why, need: d.need }));
      return cfg.sources.length || missing.length ? { sources: cfg.sources.map((x) => ({ type: x.type, what: what(x), write: x.write !== false })), missing, last: lastSync(repo) } : null;
    })(),
    // Search, in the page: the same rows as `cis search`, trimmed so the page stays small.
    search: (() => {
      const { buildSearch } = searchMod;
      if (!db.prepare("SELECT 1 FROM search LIMIT 1").get() || (db.prepare("SELECT value FROM meta WHERE key = 'search_stale'").get() as { value: string } | undefined)?.value === "1") {
        buildSearch(repo, db);
        db.prepare("INSERT OR REPLACE INTO meta VALUES ('search_stale', '0')").run();
      }
      // The page matches words by prefix, so each field only needs its distinct words (the code column repeats
      // every identifier next to its split form); meaning keeps its text, which the results show.
      const distinct = (t: string, skip: Set<string>, cap: number) => [...new Set(String(t ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !skip.has(w)))].slice(0, cap).join(" ");
      return (db.prepare("SELECT kind, ref, path, line, name, meaning, docs, strings, code FROM search").all() as any[]).map((r) => {
        const nameWords = new Set(String(r.name).toLowerCase().split(/[^\p{L}\p{N}]+/u));
        // a function's ref is its path and name, both in the row already
        return [r.kind, r.kind === "fn" ? "" : r.ref, r.path, Number(r.line), r.name, String(r.meaning ?? "").slice(0, 300), distinct(r.docs, nameWords, 30), distinct(r.strings, nameWords, 30), distinct(r.code, nameWords, 40)];
      });
    })(),
  };
  // A function many entries call (a shared lib helper) would be embedded in every flow that reaches it: store each
  // distinct sub-flow once and refer to it; the page puts them back on load.
  const refs: Record<string, unknown> = {};
  const share = (x: any): void => {
    const walk = (steps: any[]) => {
      for (const s of steps ?? []) {
        for (const t of s.targets ?? []) {
          if (!t.flow || t.flow.$ref) continue;
          share(t.flow);
          const h = createHash("sha1").update(JSON.stringify(t.flow)).digest("hex").slice(0, 12);
          refs[h] = t.flow;
          t.flow = { $ref: h };
        }
        for (const b of [s.then, s.else, s.body, s.finally, s.catch?.body, ...(s.cases ?? []).map((c: any) => c.body)]) if (b) walk(b);
      }
    };
    walk(x.steps);
  };
  for (const a of data as any[]) for (const f of a.flows) share(f.root);
  (payload as any).refs = refs;
  // </script> inside the JSON would end the script tag early; escape it.
  const json = JSON.stringify(payload).replace(/</g, "\\u003c");
  return { html: PAGE.replace("__DATA__", json).replace("__TITLE__", `${payload.repo} · codeistory`), apps: data.length, files: fileCount, flows: flowCount };
}

export function writeView(repo: string, html: string): string {
  const path = join(repo, ".codeistory", "view.html");
  writeFileSync(path, html);
  return path;
}
