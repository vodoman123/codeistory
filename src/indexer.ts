/**
 * Build or refresh the index for one repo.
 *
 * Per-file work (parse, blame) is cached by content hash, so a re-run only redoes files that
 * changed. Cross-file facts (test links, callers, gaps) are cheap and recomputed every run from
 * the cached per-file facts.
 */

import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join, posix, relative } from "node:path";
import * as coverage from "./coverage.ts";
import * as gitlog from "./gitlog.ts";
import * as owners from "./owners.ts";
import { initParsers, langFor, parseFile, type FileFacts, type Fn } from "./parse.ts";
import { connect, setMeta } from "./store.ts";

const MAX_FILE_BYTES = 1_000_000;
const BLAME_CONCURRENCY = 8;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".expo", "vendor", "__pycache__", ".venv", "venv", "Pods"]);
const STRIP_EXT = [".d.ts", ".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".py"];

export interface IndexStats {
  files: number;
  parsed: number;
  blamed: number;
  functions: number;
  testFiles: number;
  coverageReports: string[];
  seconds: number;
}

const blobHash = (data: Buffer) =>
  createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");

function wanted(path: string): boolean {
  if (!langFor(path) || path.endsWith(".d.ts") || /\.(min|bundle)\.js$/.test(path)) return false;
  return !path.split("/").slice(0, -1).some((p) => SKIP_DIRS.has(p));
}

export function moduleKey(path: string): string {
  for (const ext of STRIP_EXT) {
    if (path.endsWith(ext)) {
      path = path.slice(0, -ext.length);
      break;
    }
  }
  return path.replace(/\/(index|__init__)$/, "");
}

/** Map import specifiers to module keys of files in the repo (relative, '@/' alias, python dotted). */
export function resolveImports(importer: string, specs: string[], keys: Set<string>): Set<string> {
  const found = new Set<string>();
  const base = posix.dirname(importer);
  for (const spec of specs) {
    const cands: string[] = [];
    if (spec.startsWith(".")) {
      if (spec.includes("/") || spec === "." || spec === "..") {
        cands.push(posix.normalize(posix.join(base, spec)));
      } else {
        // python relative: .mod or ..pkg.mod
        const dots = spec.length - spec.replace(/^\.+/, "").length;
        let up = base;
        for (let i = 0; i < dots - 1; i++) up = posix.dirname(up);
        const rest = spec.replace(/^\.+/, "");
        cands.push(rest ? posix.join(up, rest.replaceAll(".", "/")) : up);
      }
    } else if (spec.startsWith("@/") || spec.startsWith("~/")) {
      cands.push(spec.slice(2), "src/" + spec.slice(2));
    } else {
      const p = spec.includes("/") ? spec : spec.replaceAll(".", "/");
      cands.push(p, "src/" + p);
    }
    for (const c of cands.map(moduleKey)) {
      if (keys.has(c)) found.add(c);
      else for (const k of keys) if (k.endsWith("/" + c)) found.add(k); // monorepo or src-layout roots
    }
  }
  return found;
}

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

export async function build(
  repoArg: string,
  opts: { reports?: string[]; progress?: (msg: string) => void } = {},
): Promise<IndexStats> {
  const t0 = Date.now();
  const say = opts.progress ?? (() => {});
  const repo = gitlog.repoRoot(repoArg);
  await initParsers();
  const db = connect(repo, true);
  const stats: IndexStats = { files: 0, parsed: 0, blamed: 0, functions: 0, testFiles: 0, coverageReports: [], seconds: 0 };

  const paths = gitlog.listFiles(repo).filter(wanted);
  say(`${paths.length} source files`);
  const { commits, byPath } = gitlog.fileHistory(repo);
  say(`${commits.size} commits in history`);
  const cached = new Map((db.prepare("SELECT * FROM file_cache").all() as unknown as CacheRow[]).map((r) => [r.path, r]));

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
    if (row?.blame_key === blameKey && row.blame) {
      const b = JSON.parse(row.blame);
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
  const drop = db.prepare("DELETE FROM file_cache WHERE path = ?");
  db.exec("BEGIN");
  for (const [path, ff] of facts) {
    const blob = blobs.get(path)!;
    const b = blames.get(path) ?? { lines: [], meta: {} };
    const shas = [...new Set(b.lines)].sort();
    const idx = new Map(shas.map((s, i) => [s, i]));
    upsert.run(
      path,
      blob,
      JSON.stringify(ff),
      `${blob}:${byPath.get(path)?.[0] ?? ""}`,
      JSON.stringify({ shas, lines: b.lines.map((s) => idx.get(s)), meta: b.meta }),
    );
  }
  for (const gone of cached.keys()) if (!facts.has(gone)) drop.run(gone);
  stats.files = facts.size;
  say(`parsed ${stats.parsed}, blamed ${stats.blamed} (rest from cache)`);

  // ---- coverage
  const known = new Set(facts.keys());
  const reports = opts.reports ?? coverage.findReports(repo);
  const cov: coverage.Coverage = new Map();
  for (const rep of reports) {
    for (const [path, lines] of coverage.readReport(rep, repo, known)) {
      let merged = cov.get(path);
      if (!merged) cov.set(path, (merged = new Map()));
      for (const [n, h] of lines) merged.set(n, (merged.get(n) ?? 0) + h);
    }
  }
  stats.coverageReports = reports.map((r) => relative(repo, r));

  // ---- name and module resolution
  const moduleOf = new Map([...facts.keys()].map((p) => [p, moduleKey(p)]));
  const moduleKeys = new Set(moduleOf.values());
  const importedModules = new Map([...facts].map(([p, ff]) => [p, resolveImports(p, ff.imports, moduleKeys)]));
  const byShort = new Map<string, [string, Fn][]>();
  for (const [p, ff] of facts) {
    if (ff.isTest) continue;
    for (const fn of ff.functions) {
      let list = byShort.get(fn.short);
      if (!list) byShort.set(fn.short, (list = []));
      list.push([p, fn]);
    }
  }

  function resolve(callerPath: string, name: string): [string, Fn][] {
    let cands = byShort.get(name);
    if (!cands) return [];
    const same = cands.filter((c) => c[0] === callerPath);
    if (same.length) return same;
    cands = cands.filter((c) => !c[1].nested);
    const imported = cands.filter((c) => importedModules.get(callerPath)!.has(moduleOf.get(c[0])!));
    if (imported.length) return imported;
    return cands.length === 1 ? cands : []; // ambiguous and not imported: don't guess
  }

  const testsOf = new Map<string, Set<string>>();
  const callersOf = new Map<string, number>();
  const calleesOf = new Map<string, Set<string>>();
  for (const [p, ff] of facts) {
    if (ff.isTest) {
      stats.testFiles++;
      const names = new Set(ff.fileCalls);
      for (const fn of ff.functions) for (const c of fn.calls) names.add(c);
      for (const name of names) {
        for (const [tp, tfn] of resolve(p, name)) {
          const id = `${tp}::${tfn.name}`;
          if (!testsOf.has(id)) testsOf.set(id, new Set());
          testsOf.get(id)!.add(p);
        }
      }
      continue;
    }
    for (const fn of ff.functions) {
      const fid = `${p}::${fn.name}`;
      for (const name of new Set(fn.calls)) {
        for (const [tp, tfn] of resolve(p, name)) {
          const tid = `${tp}::${tfn.name}`;
          if (tid === fid || tid.startsWith(fid + ".")) continue;
          if (!calleesOf.has(fid)) calleesOf.set(fid, new Set());
          calleesOf.get(fid)!.add(tid);
          if (tp !== p) callersOf.set(tid, (callersOf.get(tid) ?? 0) + 1);
        }
      }
    }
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
    const seen = new Set<string>();
    for (const fn of ff.functions) {
      let fid = `${p}::${fn.name}`;
      if (seen.has(fid)) fid = `${fid}@${fn.start}`; // same name twice in one file (overloads, repeated handlers)
      seen.add(fid);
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
      const tests = [...(testsOf.get(fid) ?? [])].sort();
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

  stats.seconds = Math.round((Date.now() - t0) / 10) / 100;
  setMeta(db, {
    repo,
    head: gitlog.head(repo) ?? "",
    indexed_at: String(Math.floor(Date.now() / 1000)),
    coverage_reports: stats.coverageReports,
    codeowners: rules.length ? "yes" : "no",
  });
  db.exec("COMMIT");
  db.close();
  return stats;
}
