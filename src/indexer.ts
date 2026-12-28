/**
 * Build or refresh the index for one repo.
 *
 * Per-file work (parse, blame) is cached by content hash, so a re-run only redoes files that
 * changed. Cross-file facts (test links, callers, gaps) are cheap and recomputed every run from
 * the cached per-file facts.
 */

import { entryUrls } from "./mounts.ts";
import { buildSearch } from "./search.ts";
import { httpTestsByFn, linkHttpTests } from "./httptests.ts";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import * as coverage from "./coverage.ts";
import * as gitlog from "./gitlog.ts";
import { appOf, loadWorkspace, scopeDirs } from "./apps.ts";
import { findStaleDocs, saveStaleDocs } from "./docs.ts";
import { collectEntries } from "./entries.ts";
import { LinkIndex } from "./links.ts";
import * as owners from "./owners.ts";
import { linkUiTests } from "./uitests.ts";
import { loadShots } from "./shots.ts";
import { FACTS_VERSION, initParsers, isSourcePath, parseFile, skippedCode, type FileFacts } from "./parse.ts";
import { replay, type ReplayStats } from "./replay.ts";
import { UserError, connect, getMeta, setMeta, type DB } from "./store.ts";

const MAX_FILE_BYTES = 1_000_000;
const BLAME_CONCURRENCY = 8;

export interface IndexStats {
  files: number;
  parsed: number;
  blamed: number;
  functions: number;
  testFiles: number;
  coverageReports: string[];
  seconds: number;
  history: ReplayStats | null; // null when no change map was built or updated
  unread: [string, number][]; // files with lines the parser couldn't make sense of, and how many, most first
  skipped: [string, number][]; // files of code in languages it can't read, by extension: [[".go", 120]]
  shared?: { imported: number; known: number; stale: number; rejected: number }; // codeistory-ai.jsonl
}

const blobHash = (data: Buffer) =>
  createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");


function topAuthors(shas: string[], meta: Record<string, gitlog.Commit>): [string, number][] {
  const counts = new Map<string, number>();
  for (const s of shas) {
    const m = s && s !== gitlog.UNCOMMITTED ? meta[s] : undefined;
    if (m) counts.set(m.author, (counts.get(m.author) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 3);
}

async function pool<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await work(items[next++]);
    }),
  );
}

interface CacheRow {
  path: string;
  blob: string;
  facts: string;
  blame_key: string | null;
  blame: string | null;
}

/** Index again when code was added, changed or removed since the last time: an answer from an old index is a wrong one. */
export async function refresh(repo: string, db: DB, say: (m: string) => void = () => {}): Promise<boolean> {
  const meta = getMeta(db);
  const at = Number(meta.indexed_at ?? 0);
  const time = (p: string) => {
    try {
      return statSync(join(repo, p)).mtimeMs / 1000;
    } catch {
      return null;
    }
  };
  const old =
    gitlog.listFiles(repo).some((p) => isSourcePath(p) && (time(p) ?? 0) > at + 1) ||
    (db.prepare("SELECT path FROM files").all() as { path: string }[]).some((r) => time(r.path) === null);
  if (!old) return false;
  say("The code changed since it was indexed: reading what changed…");
  const reports = (JSON.parse(meta.coverage_reports ?? "[]") as string[]).map((p) => join(repo, p)).filter((p) => existsSync(p));
  await build(repo, { ...(reports.length ? { reports } : {}), ...(meta.scope ? { app: meta.scope } : {}) });
  return true;
}

export async function build(
  repoArg: string,
  opts: {
    reports?: string[];
    progress?: (msg: string) => void;
    /** Build the change map: replay commit history (all of it, or from `since`). Expensive on old monorepos. */
    history?: boolean;
    since?: string;
    /** Index one app and the workspace packages it depends on (#29). For very large monorepos. */
    app?: string;
  } = {},
): Promise<IndexStats> {
  const t0 = Date.now();
  const say = opts.progress ?? (() => {});
  const repo = gitlog.repoRoot(repoArg);
  await initParsers();
  const db = connect(repo, true);
  const stats: IndexStats = { files: 0, parsed: 0, blamed: 0, functions: 0, testFiles: 0, coverageReports: [], seconds: 0, history: null, unread: [], skipped: [] };

  // facts cached by an older parser are re-parsed (a new codeistory may read more of the same file)
  const factsVersion = (db.prepare("SELECT value FROM meta WHERE key = 'facts_version'").get() as { value: string } | undefined)?.value;
  if (factsVersion !== FACTS_VERSION) {
    db.exec("DELETE FROM file_cache; DELETE FROM blob_facts;");
    db.prepare("INSERT OR REPLACE INTO meta VALUES ('facts_version', ?)").run(FACTS_VERSION);
  }
  const allFiles = gitlog.listFiles(repo);
  const ws = loadWorkspace(repo, allFiles, isSourcePath);
  let inScope = (_p: string) => true;
  if (opts.app) {
    const dirs = scopeDirs(ws.apps, opts.app);
    if (!dirs) throw new UserError(`no app named '${opts.app}' (see \`cis apps\`)`);
    inScope = (p) => dirs.some((d) => d === "" ? appOf(ws.apps, p)?.dir === "" : p === d || p.startsWith(d + "/"));
  }
  const paths = allFiles.filter((p) => isSourcePath(p) && inScope(p));
  say(`${paths.length} source files`);
  stats.skipped = skippedCode(allFiles.filter(inScope));
  const { commits, byPath } = gitlog.fileHistory(repo);
  say(`${commits.size} commits in history`);
  const cached = new Map((db.prepare("SELECT * FROM file_cache").all() as unknown as CacheRow[]).map((r) => [r.path, r]));
  const blameCached = new Map((db.prepare("SELECT path, blame_key, blame FROM blame_cache").all() as { path: string; blame_key: string; blame: string }[]).map((r) => [r.path, r]));

  // ---- per-file: parse (cached by blob) and blame (cached by blob + last commit)
  const facts = new Map<string, FileFacts>();
  const blames = new Map<string, gitlog.Blame>();
  const blobs = new Map<string, string>();
  const toBlame: string[] = [];
  for (const path of paths) {
    let data: Buffer;
    try {
      if (statSync(join(repo, path)).size > MAX_FILE_BYTES) continue;
      data = readFileSync(join(repo, path));
    } catch {
      continue;
    }
    const blob = blobHash(data);
    const row = cached.get(path);
    let ff: FileFacts | null;
    if (row?.blob === blob) {
      ff = JSON.parse(row.facts);
    } else {
      ff = parseFile(path, data.toString("utf8"));
      stats.parsed++;
    }
    if (!ff) continue;
    facts.set(path, ff);
    blobs.set(path, blob);
    const blameKey = `${blob}:${byPath.get(path)?.[0] ?? ""}`;
    const bc = blameCached.get(path);
    const kept = bc?.blame_key === blameKey && bc.blame ? bc.blame : row?.blame_key === blameKey && row.blame ? row.blame : null;
    if (kept) {
      const b = JSON.parse(kept);
      blames.set(path, { lines: (b.lines as number[]).map((i) => b.shas[i]), meta: b.meta });
    } else {
      toBlame.push(path);
    }
  }
  await pool(toBlame, BLAME_CONCURRENCY, async (path) => {
    blames.set(path, await gitlog.blame(repo, path));
  });
  stats.blamed = toBlame.length;

  const upsert = db.prepare("INSERT OR REPLACE INTO file_cache VALUES (?, ?, ?, ?, ?)");
  const keepBlame = db.prepare("INSERT OR REPLACE INTO blame_cache VALUES (?, ?, ?)");
  const drop = db.prepare("DELETE FROM file_cache WHERE path = ?");
  db.exec("BEGIN");
  for (const [path, ff] of facts) {
    const blob = blobs.get(path)!;
    const b = blames.get(path) ?? { lines: [], meta: {} };
    const shas = [...new Set(b.lines)].sort();
    const idx = new Map(shas.map((s, i) => [s, i]));
    const blameJson = JSON.stringify({ shas, lines: b.lines.map((s) => idx.get(s)), meta: b.meta });
    upsert.run(path, blob, JSON.stringify(ff), `${blob}:${byPath.get(path)?.[0] ?? ""}`, blameJson);
    keepBlame.run(path, `${blob}:${byPath.get(path)?.[0] ?? ""}`, blameJson);
  }
  for (const gone of cached.keys()) if (!facts.has(gone)) drop.run(gone);
  stats.files = facts.size;
  say(`parsed ${stats.parsed}, blamed ${stats.blamed} (rest from cache)`);

  // script blocks in HTML it can't read (<script type="text/x-template">) are skipped code too: say so
  const scriptTypes = new Map<string, number>();
  for (const ff of facts.values()) for (const t of ff.skippedScripts ?? []) scriptTypes.set(t, (scriptTypes.get(t) ?? 0) + 1);
  stats.skipped.push(...[...scriptTypes].sort((a, b) => b[1] - a[1]));

  stats.unread = [...facts].filter(([, ff]) => ff.unread).map(([p, ff]): [string, number] => [p, ff.unread!]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  // ---- coverage
  const known = new Set(facts.keys());
  const reports = opts.reports ?? coverage.findReports(repo, allFiles);
  const cov: coverage.Coverage = new Map();
  for (const rep of reports) {
    for (const [path, lines] of coverage.readReport(rep, repo, known)) {
      let merged = cov.get(path);
      if (!merged) cov.set(path, (merged = new Map()));
      for (const [n, h] of lines) merged.set(n, (merged.get(n) ?? 0) + h);
    }
  }
  stats.coverageReports = reports.map((r) => relative(repo, r));
  // Line and branch detail for the flow overlay (#33).
  db.exec("DELETE FROM line_cov; DELETE FROM branch_cov;");
  const insLine = db.prepare("INSERT OR REPLACE INTO line_cov VALUES (?,?,?)");
  for (const [p, lines] of cov) for (const [n, h] of lines) insLine.run(p, n, h);
  const insBranch = db.prepare("INSERT OR REPLACE INTO branch_cov VALUES (?,?,?,?,?)");
  for (const rep of reports) {
    for (const [p, lines] of coverage.readBranches(rep, repo, known)) {
      for (const [n, b] of lines) insBranch.run(p, n, b.arms ? JSON.stringify(b.arms) : null, b.covered, b.total);
    }
  }

  // ---- links: tests and calls
  const links = new LinkIndex(ws.aliases);
  for (const [p, ff] of facts) links.set(p, ff);
  links.flush();
  const callersOf = new Map<string, number>();
  const calleesOf = new Map<string, Set<string>>();
  for (const [p, ff] of facts) {
    if (ff.isTest) {
      stats.testFiles++;
      continue;
    }
    const ids = links.idsOf(p);
    ff.functions.forEach((fn, i) => {
      const fid = ids[i];
      for (const name of new Set(fn.calls)) {
        for (const t of links.resolve(p, name)) {
          if (t.id === fid || t.id.startsWith(fid + ".")) continue;
          if (!calleesOf.has(fid)) calleesOf.set(fid, new Set());
          calleesOf.get(fid)!.add(t.id);
          if (t.path !== p) callersOf.set(t.id, (callersOf.get(t.id) ?? 0) + 1);
        }
      }
    });
  }

  // ---- write the derived tables
  const rules = owners.load(repo);
  db.exec("DELETE FROM functions; DELETE FROM files;");
  const insFile = db.prepare("INSERT INTO files VALUES (?,?,?,?,?,?,?,?,?,?,?)");
  const insFn = db.prepare(
    "INSERT OR REPLACE INTO functions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  for (const [p, ff] of facts) {
    let { lines, meta } = blames.get(p) ?? { lines: [], meta: {} };
    if (!lines.length && !byPath.has(p)) {
      // untracked file: every line is uncommitted
      lines = Array(Math.max(0, ...ff.functions.map((f) => f.end))).fill(gitlog.UNCOMMITTED);
    }
    const pathCommits = byPath.get(p) ?? [];
    const fileCov = cov.get(p);
    insFile.run(
      p,
      ff.lang,
      ff.isTest ? 1 : 0,
      lines.length,
      pathCommits.length,
      pathCommits.filter((s) => gitlog.isFix(commits.get(s)!.subject)).length,
      pathCommits.length ? commits.get(pathCommits[0])!.time : null,
      JSON.stringify(owners.ownersFor(rules, p)),
      JSON.stringify(topAuthors(lines, meta)),
      fileCov ? fileCov.size : null,
      fileCov ? [...fileCov.values()].filter((h) => h > 0).length : null,
    );
    if (ff.isTest) continue;
    const ids = links.idsOf(p);
    for (const [i, fn] of ff.functions.entries()) {
      const fid = ids[i];
      const span = lines.slice(fn.start - 1, fn.end);
      const real = [...new Set(span)].filter((s) => s && s !== gitlog.UNCOMMITTED && meta[s]);
      const times = real.map((s) => meta[s].time);
      let covLines: number | null = null;
      let covHit: number | null = null;
      if (fileCov) {
        const inSpan = [...fileCov].filter(([n]) => n >= fn.start && n <= fn.end).map(([, h]) => h);
        covLines = inSpan.length;
        covHit = inSpan.filter((h) => h > 0).length;
      }
      const tests = links.testedBy(fid);
      const isPublic = fn.exported && !fn.nested; // internal helpers are covered through their callers
      const gaps: string[] = [];
      if (isPublic && !tests.length) gaps.push("no-tests");
      if (covLines && covHit! / covLines < 0.5) gaps.push("low-coverage");
      if (isPublic && !fn.hasDoc && fn.kind !== "component") gaps.push("no-doc");
      insFn.run(
        fid, p, fn.name, fn.short, fn.kind, fn.start, fn.end, fn.signature, fn.bodyHash,
        fn.hasDoc ? 1 : 0, fn.exported ? 1 : 0,
        real.length, real.filter((s) => gitlog.isFix(meta[s].subject)).length,
        times.length ? Math.max(...times) : null, times.length ? Math.min(...times) : null,
        span.filter((s) => s === gitlog.UNCOMMITTED).length,
        JSON.stringify(topAuthors(span, meta)),
        covLines, covHit,
        JSON.stringify(tests), callersOf.get(fid) ?? 0, JSON.stringify([...(calleesOf.get(fid) ?? [])].sort()),
        JSON.stringify(gaps),
      );
      stats.functions++;
    }
  }

  // ---- indirect tests (#8): walk callers up to two steps to a function that has tests of its own
  db.exec("DELETE FROM indirect_tests");
  const callersOfFn = new Map<string, Set<string>>();
  for (const [caller, callees] of calleesOf) for (const c of callees) callersOfFn.set(c, (callersOfFn.get(c) ?? new Set()).add(caller));
  const tested = (id: string) => links.testedBy(id).length > 0;
  const insIndirect = db.prepare("INSERT OR IGNORE INTO indirect_tests VALUES (?, ?, ?)");
  for (const [p, ff] of facts) {
    if (ff.isTest) continue;
    for (const id of links.idsOf(p)) {
      if (tested(id)) continue;
      const seen = new Set([id]);
      let frontier = [id];
      for (let step = 1; step <= 2 && frontier.length; step++) {
        const next: string[] = [];
        for (const f of frontier) {
          for (const caller of callersOfFn.get(f) ?? []) {
            if (seen.has(caller)) continue;
            seen.add(caller);
            if (tested(caller)) insIndirect.run(id, caller, step);
            else next.push(caller);
          }
        }
        frontier = next;
      }
    }
  }

  // ---- entry points (#31)
  db.exec("DELETE FROM entries");
  const insEntry = db.prepare("INSERT INTO entries VALUES (?,?,?,?,?,?,?,?,?,?)");
  const allEntries = collectEntries(ws.apps, facts, links);
  const urls = entryUrls(repo, facts, links, allEntries);
  for (const e of allEntries) {
    e.url = urls.get(e) ?? e.url ?? null; // a screen keeps the nav route it was presented under
    insEntry.run(e.app, e.kind, e.label, e.path, e.line, e.targetId, e.span?.[0] ?? null, e.span?.[1] ?? null, e.module ? 1 : 0, e.url);
  }
  // tests that reach entry points from outside (HTTP, a browser, a tRPC client): #53
  db.exec("DELETE FROM entry_tests");
  const insEntryTest = db.prepare("INSERT INTO entry_tests VALUES (?,?,?,?)");
  const http = linkHttpTests(repo, facts, allEntries);
  for (const t of http) insEntryTest.run(t.app, t.label, t.path, t.test);
  // UI tests and browser scripts: they run a screen or page from outside, so no call links them (#R-06)
  const ui = linkUiTests(facts, allEntries, loadShots(repo));
  const uiByFn = new Map<string, Set<string>>([...httpTestsByFn(http, allEntries)].map(([id, tests]) => [id, new Set(tests)]));
  const seenUi = new Set<string>();
  for (const t of ui) {
    const k = `${t.entry.app}\t${t.entry.label}\t${t.entry.path}\t${t.test}`;
    if (!seenUi.has(k)) insEntryTest.run(t.entry.app, t.entry.label, t.entry.path, t.test);
    seenUi.add(k);
    // the screen's own function, or every function of a page its scripts run, is tested by it
    const ids = t.entry.targetId ? [t.entry.targetId] : (db.prepare("SELECT id FROM functions WHERE path = ?").all(t.entry.path) as { id: string }[]).map((r) => r.id);
    for (const id of ids) uiByFn.set(id, (uiByFn.get(id) ?? new Set()).add(t.test));
  }
  const getFn = db.prepare("SELECT tests, gaps FROM functions WHERE id = ?");
  const setFn = db.prepare("UPDATE functions SET tests = ?, gaps = ? WHERE id = ?");
  for (const [id, tests] of uiByFn) {
    const row = getFn.get(id) as { tests: string; gaps: string } | undefined;
    if (!row) continue;
    const all = [...new Set([...JSON.parse(row.tests), ...tests])].sort();
    setFn.run(JSON.stringify(all), JSON.stringify((JSON.parse(row.gaps) as string[]).filter((g) => g !== "no-tests")), id);
  }

  // ---- apps (#29)
  db.exec("DELETE FROM apps");
  const insApp = db.prepare("INSERT OR REPLACE INTO apps VALUES (?,?,?,?,?,?,?,?,?,?)");
  const perApp = new Map<string, { files: number; functions: number; untested: number; gaps: number }>();
  for (const [p, ff] of facts) {
    if (ff.isTest) continue;
    const a = appOf(ws.apps, p);
    if (!a) continue;
    const s = perApp.get(a.name) ?? { files: 0, functions: 0, untested: 0, gaps: 0 };
    s.files++;
    perApp.set(a.name, s);
  }
  for (const r of db.prepare("SELECT path, gaps FROM functions").all() as { path: string; gaps: string }[]) {
    const a = appOf(ws.apps, r.path);
    const s = a && perApp.get(a.name);
    if (!s) continue;
    const g: string[] = JSON.parse(r.gaps);
    s.functions++;
    s.untested += +g.includes("no-tests");
    s.gaps += g.length;
  }
  for (const a of ws.apps) {
    const s = perApp.get(a.name);
    if (!s) continue; // outside the indexed scope, or no source
    insApp.run(a.name, a.dir, a.kind, a.lang, a.source, JSON.stringify(a.dependsOn), s.files, s.functions, s.untested, s.gaps);
  }

  stats.seconds = Math.round((Date.now() - t0) / 10) / 100;
  setMeta(db, {
    unread: stats.unread,
    scope: opts.app ?? "",
    repo,
    head: gitlog.head(repo) ?? "",
    indexed_at: String(Math.floor(Date.now() / 1000)),
    indexed_run: randomUUID(),
    coverage_reports: stats.coverageReports,
    codeowners: rules.length ? "yes" : "no",
  });
  db.exec("COMMIT");
  // The change map is opt-in, since replaying years of a monorepo is expensive. Once built, keep it current:
  // that only replays commits added since the last run.
  const hasMap = !!db.prepare("SELECT 1 FROM meta WHERE key = 'replay_head'").get();
  if (opts.history || opts.since !== undefined || hasMap) {
    stats.history = await replay(repo, db, { since: opts.since, progress: say, scope: inScope, aliases: ws.aliases });
  }
  // ---- docs that may be stale (#17): after the replay, which knows which functions were removed
  const stale = await findStaleDocs(repo, db, facts, blames, links, allFiles.filter((p) => inScope(p)));
  db.exec("BEGIN");
  saveStaleDocs(db, stale);
  db.exec("COMMIT");
  // ---- what teammates' models already wrote (codeistory-ai.jsonl), checked against this code before it's kept
  const { importAI } = await import("./share.ts");
  const shared = importAI(repo, db);
  if (shared) {
    stats.shared = shared;
    say?.(`shared AI results: ${shared.imported} imported, ${shared.known} already here, ${shared.stale} for code that has changed${shared.rejected ? `, ${shared.rejected} rejected` : ""}`);
  }
  // ---- search (src/search.ts): last, so it covers entries, functions and what models wrote
  buildSearch(repo, db);
  db.prepare("INSERT OR REPLACE INTO meta VALUES ('search_stale', '0')").run();
  db.close();
  stats.seconds = Math.round((Date.now() - t0) / 10) / 100;
  return stats;
}
