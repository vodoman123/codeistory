/** Read-side queries and plain-text rendering. Every view has a --json twin for agents. */

import type { DB } from "./store.ts";
import { describeStale, staleDocRows } from "./docs.ts";
import { rising, sparkline, trend } from "./trend.ts";
import { current } from "./infer.ts";
import { getMeta, UserError } from "./store.ts";

const GAP_WEIGHT: Record<string, number> = { "no-tests": 2, "low-coverage": 2, "no-doc": 1 };
const GAP_LABEL: Record<string, string> = { "no-tests": "no tests", "low-coverage": "low coverage", "no-doc": "no doc" };

const date = (ts: number | null | undefined) => (ts ? new Date(ts * 1000).toISOString().slice(0, 10) : "—");

function age(ts: number): string {
  const days = Math.floor((Date.now() / 1000 - ts) / 86400);
  return days < 60 ? `${days}d` : `${Math.floor(days / 30)}mo`;
}

export interface FileRow {
  path: string;
  score: number;
  functions: number;
  untested: number;
  undocumented: number;
  lowCoverage: number;
  coverage: number | null;
  commits: number;
  fixCommits: number;
  lastCommit: string;
  owners: string[];
  topAuthors: [string, number][];
  feature: string | null; // inferred (#37): the product feature this file belongs to
  staleDocs: number; // doc comments in this file, or Markdown about its functions, older than the code (#17)
  trend: number[] | null; // open gaps over the last 8 weeks, from the change map (#26); null without one
  rising: boolean;
}

/**
 * Source files ranked worst first.
 *
 * Score (v0, guessed weights; the replay backtest is what will set them): weighted gaps across the
 * file's functions + 1.5 per fix commit (max 5) + 0.2 per commit (max 20).
 */
export interface AppRow {
  name: string;
  dir: string;
  kind: string;
  lang: string;
  source: string;
  dependsOn: string[];
  files: number;
  functions: number;
  untested: number;
  gaps: number;
}

export function appRows(db: DB): AppRow[] {
  return (db.prepare("SELECT * FROM apps ORDER BY dir = '', dir").all() as any[]).map((r) => ({
    name: r.name, dir: r.dir, kind: r.kind, lang: r.lang, source: r.source, dependsOn: JSON.parse(r.depends_on),
    files: r.files, functions: r.functions, untested: r.untested, gaps: r.gaps,
  }));
}

/** Is `path` in this app (and not in an app nested inside it)? */
export function pathInApp(apps: AppRow[], app: AppRow, path: string): boolean {
  let best: AppRow | undefined;
  for (const a of apps) if (a.dir === "" || path === a.dir || path.startsWith(a.dir + "/")) if (!best || a.dir.length > best.dir.length) best = a;
  return best?.name === app.name;
}

export function findApp(db: DB, name: string): { app: AppRow; apps: AppRow[] } {
  const apps = appRows(db);
  const app = apps.find((a) => a.name === name) ?? apps.find((a) => a.dir === name.replace(/\/+$/, ""));
  if (!app) throw new UserError(`no app named '${name}'. Apps: ${apps.map((a) => a.name).join(", ") || "none (run cis index)"}`);
  return { app, apps };
}

export interface EntryRow {
  app: string;
  kind: string;
  label: string;
  path: string;
  line: number;
  targetId: string | null;
  span: [number, number] | null;
  module: boolean;
  url: string | null; // with mount prefixes (#59)
  tests: number | null;
  gaps: string[];
}

/**
 * Entries a label names: exactly, or a screen by its bare name ("Players" for "screen Players"), or every
 * platform's screen of that name ("screen Room" → "screen Room (iOS)" and "screen Room (Android)").
 */
export function matchEntries(rows: EntryRow[], query: string): EntryRow[] {
  const q = query.trim().toLowerCase();
  const exact = rows.filter((e) => e.label.toLowerCase() === q);
  if (exact.length) return exact;
  const withScreen = q.startsWith("screen ") ? q : `screen ${q}`;
  const screen = rows.filter((e) => e.label.toLowerCase() === withScreen);
  if (screen.length) return screen;
  return rows.filter((e) => e.label.toLowerCase().startsWith(`${withScreen} (`));
}

export function entryRows(db: DB, app?: string): EntryRow[] {
  const name = app ? findApp(db, app).app.name : null;
  const rows = (name ? db.prepare("SELECT * FROM entries WHERE app = ?").all(name) : db.prepare("SELECT * FROM entries").all()) as any[];
  const fn = db.prepare("SELECT tests, gaps FROM functions WHERE id = ?");
  return rows.map((r) => {
    const f = r.target_id ? (fn.get(r.target_id) as any) : null;
    return {
      app: r.app, kind: r.kind, label: r.label, path: r.path, line: r.line, targetId: r.target_id,
      span: r.span_start ? [r.span_start, r.span_end] : null, module: !!r.module, url: r.url ?? null,
      tests: f ? JSON.parse(f.tests).length : null, gaps: f ? JSON.parse(f.gaps) : [],
    };
  });
}

export function renderEntries(rows: EntryRow[], limit = 40): string {
  if (!rows.length) return "No entry points found. Run `cis index`, or check `cis apps` for the app name.";
  const out: string[] = [];
  const byApp = new Map<string, EntryRow[]>();
  for (const r of rows) byApp.set(r.app, [...(byApp.get(r.app) ?? []), r]);
  for (const [app, list] of byApp) {
    out.push(`${app}  (${list.length} entr${list.length === 1 ? "y" : "ies"})`);
    const lw = Math.min(Math.max(...list.slice(0, limit).map((r) => r.label.length)), 44);
    for (const r of list.slice(0, limit)) {
      const target = r.targetId ? `${r.targetId.split("::")[1]}()` : r.module ? (r.span && r.span[0] > 1 ? "" : "top of file") : r.span ? "" : "—";
      const health = r.tests === null ? "" : r.tests ? `${r.tests} test file${r.tests === 1 ? "" : "s"}` : r.gaps.includes("no-tests") ? "no tests" : "";
      out.push(`  ${r.label.padEnd(lw)}  ${target.padEnd(26)}  ${`${r.path}:${r.line}`.padEnd(44)}  ${health}`.trimEnd());
    }
    if (list.length > limit) out.push(`  … ${list.length - limit} more (--json for all)`);
    out.push("");
  }
  out.push("Follow one: cis flow \"<label>\" --app <app>");
  return out.join("\n");
}

export function renderApps(apps: AppRow[], lines?: { label: string; names: string[] }[]): string {
  if (!apps.length) return "No apps found (run `cis index`).";
  // in the order people read them, a folder of small apps folded into one row
  if (lines) {
    const byName = new Map(apps.map((a) => [a.name, a]));
    const folded: AppRow[] = [];
    for (const l of lines) {
      const rows = l.names.map((n) => byName.get(n)).filter((a): a is AppRow => !!a);
      if (rows.length === 1) folded.push(rows[0]);
      else if (rows.length) folded.push({ ...rows[0], name: l.label, dir: rows[0].dir.slice(0, rows[0].dir.lastIndexOf("/")) || ".", files: rows.reduce((s, a) => s + a.files, 0), functions: rows.reduce((s, a) => s + a.functions, 0), untested: rows.reduce((s, a) => s + a.untested, 0), dependsOn: [] });
    }
    apps = folded;
  }
  const nw = Math.min(Math.max(...apps.map((a) => a.name.length)), 36);
  const dw = Math.min(Math.max(...apps.map((a) => (a.dir || ".").length)), 36);
  const out = [`${"app".padEnd(nw)}  ${"folder".padEnd(dw)}  ${"kind".padEnd(7)}  ${"files".padStart(5)}  ${"fns".padStart(5)}  ${"untested".padStart(8)}  uses`];
  out.push("─".repeat(out[0].length + 6));
  for (const a of apps) {
    out.push(
      `${a.name.padEnd(nw)}  ${(a.dir || ".").padEnd(dw)}  ${a.kind.padEnd(7)}  ${String(a.files).padStart(5)}  ${String(a.functions).padStart(5)}  ${String(a.untested).padStart(8)}  ${a.dependsOn.join(", ") || "—"}`,
    );
  }
  out.push("", `${apps.length} app${apps.length === 1 ? "" : "s"} · scope any view with --app <name>`);
  return out.join("\n");
}

/** Open gaps per file and folder over the last `n` weeks, when there's a change map. */
function recentTrend(db: DB, n = 8): Map<string, number[]> | null {
  if (!db.prepare("SELECT 1 FROM meta WHERE key = 'replay_head'").get()) return null;
  try {
    const t = trend(db, { every: "week" });
    return new Map(Object.entries(t.series).map(([k, pts]) => [k, pts.slice(-n).map((p) => p.gaps)]));
  } catch {
    return null; // too little history for a trend
  }
}

export function risingFolders(db: DB, prefix = ""): { folder: string; gaps: number[] }[] {
  const t = recentTrend(db);
  if (!t) return [];
  return [...t]
    .filter(([k, v]) => k && !/\.[a-z]+$/i.test(k) && (!prefix || k.startsWith(prefix)) && rising(v))
    .map(([folder, gaps]) => ({ folder, gaps }))
    .sort((a, b) => b.gaps.at(-1)! - b.gaps[0] - (a.gaps.at(-1)! - a.gaps[0]));
}

export function fileRows(db: DB, prefix = "", app?: string): FileRow[] {
  const recent = recentTrend(db);
  let files = db.prepare("SELECT * FROM files WHERE is_test = 0 AND path LIKE ? || '%'").all(prefix) as any[];
  if (app) {
    const { app: a, apps } = findApp(db, app);
    files = files.filter((f) => pathInApp(apps, a, f.path));
  }
  const agg = new Map(files.map((f) => [f.path, { functions: 0, untested: 0, undocumented: 0, lowCoverage: 0, gapScore: 0 }]));
  for (const r of db.prepare("SELECT path, gaps FROM functions WHERE path LIKE ? || '%'").all(prefix) as any[]) {
    const a = agg.get(r.path);
    if (!a) continue;
    const gaps: string[] = JSON.parse(r.gaps);
    a.functions++;
    a.untested += +gaps.includes("no-tests");
    a.undocumented += +gaps.includes("no-doc");
    a.lowCoverage += +gaps.includes("low-coverage");
    a.gapScore += gaps.reduce((s, g) => s + GAP_WEIGHT[g], 0);
  }
  const rows = files.map((f): FileRow => {
    const a = agg.get(f.path)!;
    const score = a.gapScore + 1.5 * Math.min(f.fix_commits, 5) + 0.2 * Math.min(f.commits, 20);
    return {
      path: f.path,
      score: Math.round(score * 10) / 10,
      functions: a.functions,
      untested: a.untested,
      undocumented: a.undocumented,
      lowCoverage: a.lowCoverage,
      coverage: f.cov_lines ? Math.round((100 * f.cov_hit) / f.cov_lines) : null,
      commits: f.commits,
      fixCommits: f.fix_commits,
      lastCommit: date(f.last_commit_time),
      owners: JSON.parse(f.owners),
      topAuthors: JSON.parse(f.top_authors),
      feature: current(db, "feature", f.path)?.text ?? null,
      staleDocs: (db.prepare("SELECT COUNT(*) AS n FROM stale_docs WHERE fid LIKE ? || '::%'").get(f.path) as { n: number }).n,
      trend: recent?.get(f.path) ?? (recent ? [] : null),
      rising: rising(recent?.get(f.path) ?? []),
    };
  });
  return rows.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
}

export function renderMap(rows: FileRow[], limit: number): string {
  if (!rows.length) return "No source files match.";
  const hasCov = rows.some((r) => r.coverage !== null);
  const shown = rows.slice(0, limit);
  const width = Math.min(Math.max(...shown.map((r) => r.path.length)), 60);
  let head = `${"file".padEnd(width)}  ${"score".padStart(5)}  ${"fns".padStart(4)}  ${"untested".padStart(8)}  ${"no doc".padStart(6)}`;
  if (hasCov) head += `  ${"cov".padStart(4)}`;
  const hasTrend = rows.some((r) => r.trend && r.trend.length);
  head += `  ${"commits".padStart(7)}  ${"fixes".padStart(5)}  last change`;
  if (hasTrend) head += "  gaps, 8 weeks";
  const out = [head, "─".repeat(head.length)];
  for (const r of shown) {
    const path = r.path.length <= width ? r.path : "…" + r.path.slice(-(width - 1));
    let line = `${path.padEnd(width)}  ${String(r.score).padStart(5)}  ${String(r.functions).padStart(4)}  ${String(r.untested).padStart(8)}  ${String(r.undocumented).padStart(6)}`;
    if (hasCov) line += `  ${(r.coverage !== null ? `${r.coverage}%` : "—").padStart(4)}`;
    line += `  ${String(r.commits).padStart(7)}  ${String(r.fixCommits).padStart(5)}  ${r.lastCommit}`;
    if (hasTrend) line += `   ${r.trend && r.trend.length ? sparkline(r.trend) : "".padEnd(8)}${r.rising ? "  rising" : ""}`;
    out.push(line);
  }
  if (rows.length > limit) out.push(`… ${rows.length - limit} more files (--limit to show more)`);
  const sum = (k: "functions" | "untested" | "undocumented") => rows.reduce((s, r) => s + r[k], 0);
  out.push(
    "",
    `${rows.length} files · ${sum("functions")} functions · ${sum("untested")} public functions with no tests · ${sum("undocumented")} with no doc`,
  );
  const stale = rows.reduce((s, r) => s + r.staleDocs, 0);
  if (stale) out.push(`${stale} doc${stale === 1 ? "" : "s"} may be stale: the code changed after them (cis docs)`);
  if (!hasCov) out.push("No coverage report found. Pass --coverage <lcov.info|coverage.xml> to `cis index`.");
  return out.join("\n");
}

/** Match an exact id, a file path, path:name, qualified name, bare name, then a substring. */
export function findFunctions(db: DB, query: string): any[] {
  const q = query.replace("::", ":");
  const tries: [string, string][] = [
    ["SELECT * FROM functions WHERE id = ?", query],
    ["SELECT * FROM functions WHERE path = ?", query],
    ["SELECT * FROM functions WHERE path || ':' || name = ?", q],
    ["SELECT * FROM functions WHERE name = ?", query],
    ["SELECT * FROM functions WHERE short = ?", query],
    ["SELECT * FROM functions WHERE name LIKE '%' || ? || '%'", query],
  ];
  for (const [sql, arg] of tries) {
    const rows = db.prepare(sql + " ORDER BY path, start").all(arg);
    if (rows.length) return rows;
  }
  return [];
}

export function functionDetail(db: DB, row: any) {
  const callers = (db.prepare("SELECT id, callees FROM functions WHERE callees LIKE ?").all(`%"${row.id}"%`) as any[])
    .filter((r) => JSON.parse(r.callees).includes(row.id))
    .map((r) => r.id as string);
  const file = db.prepare("SELECT owners FROM files WHERE path = ?").get(row.path) as any;
  return {
    id: row.id as string,
    path: row.path as string,
    name: row.name as string,
    kind: row.kind as string,
    start: row.start as number,
    end: row.end as number,
    signature: row.signature as string,
    exported: !!row.exported,
    hasDoc: !!row.has_doc,
    tests: JSON.parse(row.tests) as string[],
    // tests that run it from outside: a UI test of its screen, a browser script opening its page
    uiTests: (db.prepare("SELECT DISTINCT et.test FROM entry_tests et JOIN entries e ON e.app = et.app AND e.label = et.label AND e.path = et.path WHERE e.target_id = ? OR (e.module = 1 AND e.path = ? AND e.path LIKE '%.htm%')").all(row.id, row.path) as { test: string }[]).map((r) => r.test),
    coverage: row.cov_lines === null ? null : { lines: row.cov_lines as number, hit: row.cov_hit as number },
    commits: row.commits as number,
    fixCommits: row.fix_commits as number,
    lastChanged: date(row.last_changed),
    firstSeen: date(row.first_seen),
    uncommittedLines: row.uncommitted_lines as number,
    topAuthors: JSON.parse(row.top_authors) as [string, number][],
    owners: file ? (JSON.parse(file.owners) as string[]) : [],
    callees: JSON.parse(row.callees) as string[],
    callers,
    gaps: JSON.parse(row.gaps) as string[],
    history: historySummary(db, row.id),
    summary: current(db, "summary", row.id), // inferred (#37); null until a model has written one for this code
    feature: current(db, "feature", row.path)?.text ?? null,
    staleDocs: staleDocRows(db, { fid: row.id }),
    indirectTests: (db.prepare("SELECT via, steps FROM indirect_tests WHERE fid = ? ORDER BY steps, via").all(row.id) as { via: string; steps: number }[]),
  };
}

export type FunctionDetail = ReturnType<typeof functionDetail>;

function shortList(ids: string[]): string {
  const names = ids.slice(0, 8).map((c) => c.split("::")[1]);
  return names.length ? names.join(", ") + (ids.length > 8 ? " …" : "") : "—";
}

export function renderFunction(d: FunctionDetail): string {
  const out = [
    `${d.path} :: ${d.name}`,
    ...(d.summary ? [`  “${d.summary.text}” (inferred, ${d.summary.model})`] : []),
    ...(d.feature ? [`  feature: ${d.feature} (inferred)`] : []),
    "  " + [d.kind, d.exported ? "exported" : "internal", `lines ${d.start}–${d.end}`].join(" · "),
  ];
  const row = (label: string, value: string) => out.push(`  ${label.padEnd(10)} ${value}`);
  row("signature", d.signature || "—");
  row("tests", d.tests.length ? d.tests.map((t: string) => (d.uiTests.includes(t) ? `${t} (UI test)` : t)).join(", ") : d.indirectTests.length ? `none of its own; reached from tested ${d.indirectTests.slice(0, 3).map((x) => `${x.via.split("::")[1]}()`).join(", ")}${d.indirectTests.length > 3 ? " …" : ""} (indirect)` : "none found");
  if (!d.coverage) row("coverage", "no report");
  else if (!d.coverage.lines) row("coverage", "no executable lines in report");
  else row("coverage", `${Math.round((100 * d.coverage.hit) / d.coverage.lines)}% of ${d.coverage.lines} lines`);
  row("doc", d.hasDoc ? "yes" : "no");
  for (const s of d.staleDocs) row("stale doc", describeStale(s));
  const h = d.history;
  if (!h) row("history", "no change map yet (run `cis index --history`)");
  else if (!h.tracked) row("history", "not in committed history yet (new or uncommitted)");
  else {
    let line = `changed in ${h.changes} commit${h.changes === 1 ? "" : "s"} since ${h.since}`;
    if (h.fixes) line += ` (${h.fixes} look like fixes)`;
    if (h.renames) line += ` · renamed or moved ${h.renames}×`;
    row("history", line + ` · \`cis history ${d.name}\``);
  }
  let blame = `from ${d.commits} commit${d.commits === 1 ? "" : "s"}`;
  if (d.fixCommits) blame += ` (${d.fixCommits} look like fixes)`;
  blame += ` · last changed ${d.lastChanged}`;
  if (d.uncommittedLines) blame += ` · ${d.uncommittedLines} uncommitted lines`;
  row("lines", blame);
  row("authors", d.topAuthors.map(([a, n]) => `${a} (${n} lines)`).join(", ") || "—");
  row("owners", d.owners.join(", ") || "— (no CODEOWNERS rule)");
  row("calls", shortList(d.callees));
  row("called by", shortList(d.callers));
  row("gaps", d.gaps.map((g) => GAP_LABEL[g]).join(", ") || "none");
  return out.join("\n");
}

function changeMap(db: DB, meta: Record<string, string>): string {
  if (!meta.replay_head) return "not built (`cis index --history`)";
  const c = db.prepare("SELECT COUNT(*) AS n, MIN(time) AS lo FROM commits WHERE idx > 0").get() as { n: number; lo: number };
  const e = db.prepare("SELECT COUNT(*) AS n FROM fn_events").get() as { n: number };
  const scope = meta.replay_since === "all" ? "all history" : `since ${meta.replay_since}`;
  return `${c.n} commits on ${meta.replay_ref ?? "HEAD"} (${scope}, first ${date(c.lo)}) · ${e.n} function events`;
}

export function status(db: DB) {
  const meta = getMeta(db);
  const one = (sql: string) => Object.values(db.prepare(sql).get() as object)[0] as number;
  const at = meta.indexed_at ? Number(meta.indexed_at) : null;
  return {
    repo: meta.repo ?? null,
    head: meta.head ?? null,
    indexed: at ? `${date(at)} (${age(at)} ago)` : null,
    sourceFiles: one("SELECT COUNT(*) FROM files WHERE is_test = 0"),
    testFiles: one("SELECT COUNT(*) FROM files WHERE is_test = 1"),
    functions: one("SELECT COUNT(*) FROM functions"),
    functionsWithTests: one("SELECT COUNT(*) FROM functions WHERE tests != '[]'"),
    functionsWithGaps: one("SELECT COUNT(*) FROM functions WHERE gaps != '[]'"),
    coverageReports: JSON.parse(meta.coverage_reports ?? "[]") as string[],
    codeowners: meta.codeowners === "yes",
    unread: JSON.parse(meta.unread ?? "[]") as [string, number][], // files with lines the parser couldn't read, and how many
    changeMap: changeMap(db, meta),
  };
}

// ---------------------------------------------------------------- history (from the replay)

const CHANGE_LABEL: Record<string, string> = {
  baseline: "existed",
  added: "added",
  removed: "removed",
  renamed: "renamed",
  body: "changed",
  signature: "signature",
  "doc-added": "doc added",
  "doc-removed": "doc removed",
  exported: "exported",
  unexported: "unexported",
  "tests-added": "tests +",
  "tests-lost": "tests −",
};
const EDITS = new Set(["added", "body", "signature", "renamed"]);

function lineageOf(db: DB, fid: string): number | null {
  const row = db.prepare("SELECT lid FROM lineages WHERE fid = ? ORDER BY alive DESC, lid DESC LIMIT 1").get(fid) as
    | { lid: number }
    | undefined;
  return row?.lid ?? null;
}

const ticketLine = (db: DB, sha: string): string | null => {
  const rows = db
    .prepare("SELECT ct.key, ct.how, t.title FROM change_tickets ct LEFT JOIN tickets t ON t.key = ct.key WHERE ct.sha = ? ORDER BY ct.how = 'closes' DESC, ct.how = 'pr' DESC")
    .all(sha) as { key: string; how: string; title: string | null }[];
  if (!rows.length) return null;
  const r = rows[0];
  return `${r.key}${r.title ? ` ${r.title}` : ""}${rows.length > 1 ? ` (+${rows.length - 1})` : ""}`;
};

export function historyEvents(db: DB, fid: string) {
  const lid = lineageOf(db, fid);
  if (lid === null) return null;
  return (
    db
      .prepare(
        `SELECT e.idx, e.fid, e.changes, e.renamed_from, e.lines, e.tests, e.gaps, e.has_doc,
                c.sha, c.time, c.author, c.subject, c.is_fix
         FROM fn_events e JOIN commits c ON c.idx = e.idx WHERE e.lid = ? ORDER BY e.idx`,
      )
      .all(lid) as any[]
  ).map((r) => ({
    sha: r.sha as string,
    date: date(r.time),
    author: r.author as string,
    subject: r.subject as string,
    fix: !!r.is_fix,
    fid: r.fid as string,
    changes: JSON.parse(r.changes) as string[],
    renamedFrom: (r.renamed_from as string | null) ?? undefined,
    lines: r.lines as number,
    tests: JSON.parse(r.tests) as string[],
    gaps: JSON.parse(r.gaps) as string[],
    ticket: ticketLine(db, r.sha),
    sha40: r.sha as string,
  }));
}

export type HistoryEvent = NonNullable<ReturnType<typeof historyEvents>>[number];

function historySummary(db: DB, fid: string) {
  const replayed = db.prepare("SELECT MIN(idx) AS lo, COUNT(*) AS n FROM commits").get() as { lo: number | null; n: number };
  if (!replayed.n) return null;
  const events = historyEvents(db, fid);
  const first = db.prepare("SELECT time FROM commits ORDER BY idx LIMIT 1").get() as { time: number };
  if (!events) return { tracked: false, changes: 0, fixes: 0, renames: 0, since: date(first.time) };
  const edits = events.filter((e) => e.changes.some((c) => EDITS.has(c)));
  return {
    tracked: true,
    changes: edits.length,
    fixes: edits.filter((e) => e.fix).length,
    renames: events.filter((e) => e.changes.includes("renamed")).length,
    since: date(first.time),
  };
}

export function renderHistory(fid: string, events: HistoryEvent[]): string {
  const out = [`${fid}`];
  const width = Math.min(Math.max(...events.map((e) => describe(e).length), 8), 34);
  for (const e of events) {
    const what = describe(e);
    const subject = e.subject.length > 60 ? e.subject.slice(0, 59) + "…" : e.subject;
    out.push(`  ${e.date}  ${e.sha.slice(0, 7)}  ${what.padEnd(width)}  ${e.fix ? "fix · " : ""}${subject}`);
    if (e.ticket && !subject.includes(e.ticket.split(" ")[0])) out.push(`  ${"".padEnd(10)}  ${"".padEnd(7)}  ${"".padEnd(width)}  ↳ ${e.ticket.length > 70 ? e.ticket.slice(0, 69) + "…" : e.ticket}`);
  }
  const last = events.at(-1)!;
  out.push("", `  now: ${last.lines} lines · ${last.tests.length} test file${last.tests.length === 1 ? "" : "s"} · gaps: ${last.gaps.map((g) => GAP_LABEL[g]).join(", ") || "none"}`);
  return out.join("\n");
}

function describe(e: HistoryEvent): string {
  const parts = e.changes.map((c) => CHANGE_LABEL[c] ?? c);
  if (e.renamedFrom) parts[0] = `from ${e.renamedFrom.split("::")[1]}`;
  if (e.renamedFrom && e.renamedFrom.split("::")[0] !== e.fid.split("::")[0]) parts[0] = `moved from ${e.renamedFrom}`;
  return parts.join(", ");
}
