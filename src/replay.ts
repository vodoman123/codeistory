/**
 * Replay the default branch's first-parent history into per-function events.
 *
 * Blame only sees lines that still exist. Replay walks every PR merge (or direct commit) oldest first,
 * re-parses only the files each one changed, and records an event whenever something about a function
 * changed: added, removed, renamed or moved, body or signature changed, doc added or removed, exported
 * or not, tests gained or lost. Each function is a lineage that follows it across renames and moves.
 *
 * No model calls, by design: the backtest (#4) needs each past PR's card to come out the same every run,
 * and replaying years of history has to stay cheap (docs/DESIGN.md).
 *
 * Cheap to repeat: parse results are cached by blob, so a file version is parsed once however many
 * commits hold it, and a re-run continues from the last replayed commit instead of starting over.
 */

import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { createHash } from "node:crypto";
import * as gitlog from "./gitlog.ts";
import { LinkIndex } from "./links.ts";
import { applyStep, gapsOf, snapOf as snapAt, sourceIds, type FileChange, type Snap } from "./step.ts";
import { isSourcePath, isTestPath, langFor, parseFile, type FileFacts } from "./parse.ts";
import { getMeta, setMeta, type DB } from "./store.ts";

export const DEFAULT_SINCE = "all"; // the change map covers every commit unless --since narrows it
const MAX_BLOB_BYTES = 1_000_000;

export interface ReplayStats {
  commits: number;
  events: number;
  parsed: number; // file versions parsed (the rest came from cache)
  resumed: boolean;
  since: string;
  seconds: number;
}

type Stored = Omit<FileFacts, "path" | "isTest">;

/** Parse results by blob, in memory and in the database, so a file version is parsed once. */
export class FactsCache {
  /**
   * Recent file versions, newest last. Bounded (#15): a long replay used to hold every version it had parsed,
   * growing past 480 MB on hono; older versions are read back from the database on the rare later use.
   */
  private mem = new Map<string, Stored>();
  static LIMIT = Number(process.env.CIS_FACTS_CACHE ?? 3000);
  parsed = 0;
  private get: ReturnType<DB["prepare"]>;
  private has: ReturnType<DB["prepare"]>;
  private put: ReturnType<DB["prepare"]>;

  private remember(key: string, stored: Stored) {
    this.mem.delete(key);
    this.mem.set(key, stored);
    if (this.mem.size > FactsCache.LIMIT) this.mem.delete(this.mem.keys().next().value!);
  }

  private repo: string;

  constructor(repo: string, db: DB) {
    this.repo = repo;
    this.get = db.prepare("SELECT facts FROM blob_facts WHERE key = ?");
    this.has = db.prepare("SELECT 1 FROM blob_facts WHERE key = ?");
    this.put = db.prepare("INSERT OR REPLACE INTO blob_facts VALUES (?, ?)");
  }

  private key = (path: string, blob: string) => `${langFor(path)}:${blob}`;

  /**
   * Parse the versions not cached yet on several threads (#57) and store them, so load() finds them. Worth it only
   * for many versions: a worker costs a parser setup.
   */
  async preload(items: Iterable<[string, string]>, say?: (msg: string) => void, threads = Number(process.env.CIS_PARSE_THREADS) || Math.min(8, Math.max(1, availableParallelism() - 1))) {
    const missing = new Map<string, string>();
    for (const [path, blob] of items) {
      const key = this.key(path, blob);
      if (this.mem.has(key) || missing.has(key) || this.has.get(key)) continue;
      missing.set(key, path);
    }
    if (missing.size < 300 || threads < 2) return;
    const t0 = Date.now();
    say?.(`parsing ${missing.size} file versions on ${threads} threads`);
    const url = new URL(import.meta.url.endsWith(".ts") ? "./parse-worker.ts" : "./parse-worker.js", import.meta.url);
    const workers = Array.from({ length: threads }, () => new Worker(url));
    const ask = (w: Worker, batch: [string, string, string | null][]) =>
      new Promise<[string, string, boolean][]>((ok, fail) => {
        const done = (m: [string, string, boolean][]) => (w.off("error", bad), ok(m));
        const bad = (e: Error) => (w.off("message", done), fail(e));
        w.once("message", done);
        w.once("error", bad);
        w.postMessage(batch);
      });
    try {
      const entries = [...missing];
      let n = 0;
      // chunks of file contents, split across the threads; stored as each chunk comes back
      for (let c = 0; c < entries.length; c += 2000) {
        const chunk = entries.slice(c, c + 2000);
        const contents = gitlog.readBlobs(this.repo, [...new Set(chunk.map(([k]) => k.slice(k.indexOf(":") + 1)))]);
        const jobs: [string, string, string | null][] = chunk.map(([key, path]) => {
          const data = contents.get(key.slice(key.indexOf(":") + 1));
          return [key, path, data && data.length <= MAX_BLOB_BYTES ? data.toString("utf8") : null];
        });
        const per = Math.ceil(jobs.length / threads);
        const results = await Promise.all(workers.map((w, i) => ask(w, jobs.slice(i * per, (i + 1) * per))));
        for (const r of results) {
          for (const [key, facts, parsed] of r) {
            this.put.run(key, facts);
            if (parsed) this.parsed++;
          }
        }
        n += chunk.length;
        say?.(`  ${n}/${missing.size} parsed (${Math.round((Date.now() - t0) / 1000)}s)`);
      }
    } finally {
      await Promise.all(workers.map((w) => w.terminate()));
    }
  }

  /** Make sure facts for every (path, blob) are in memory: from memory, the database, or a fresh parse. */
  load(items: Iterable<[string, string]>, say?: (msg: string) => void) {
    const missing = new Map<string, string>(); // key → a path with that blob, for its language
    for (const [path, blob] of items) {
      const key = this.key(path, blob);
      if (this.mem.has(key) || missing.has(key)) continue;
      if (!this.has.get(key)) missing.set(key, path); // in the database already: read it when it's used
    }
    if (!missing.size) return;
    const t0 = Date.now();
    say?.(`parsing ${missing.size} file versions`);
    const every = Math.max(500, Math.ceil(missing.size / 10));
    let n = 0;
    // Read and parse in chunks, so only a chunk's file contents are held at once (#15).
    const entries = [...missing];
    for (let c = 0; c < entries.length; c += 400) {
      const chunk = entries.slice(c, c + 400);
      const contents = gitlog.readBlobs(this.repo, [...new Set(chunk.map(([k]) => k.slice(k.indexOf(":") + 1)))]);
      for (const [key, path] of chunk) {
      if (++n % every === 0) say?.(`  ${n}/${missing.size} parsed (${Math.round((Date.now() - t0) / 1000)}s)`);
      const data = contents.get(key.slice(key.indexOf(":") + 1));
      let stored: Stored = { lang: langFor(path)!, functions: [], fileCalls: [], imports: [], reexports: [], entries: [], bindings: [] };
      if (data && data.length <= MAX_BLOB_BYTES) {
        const ff = parseFile(path, data.toString("utf8"));
        if (ff) stored = { lang: ff.lang, functions: ff.functions, fileCalls: ff.fileCalls, imports: ff.imports, reexports: ff.reexports, entries: ff.entries, defaultExport: ff.defaultExport, bindings: ff.bindings };
        this.parsed++;
      }
      this.remember(key, stored);
      this.put.run(key, JSON.stringify(stored));
      }
    }
  }

  /** Parse content that isn't in git yet (the working tree) and cache it under its blob hash. */
  loadContent(path: string, data: Buffer): string {
    const blob = createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex");
    const key = this.key(path, blob);
    if (this.mem.has(key)) return blob;
    const row = this.get.get(key) as { facts: string } | undefined;
    if (row) {
      this.remember(key, JSON.parse(row.facts));
      return blob;
    }
    let stored: Stored = { lang: langFor(path)!, functions: [], fileCalls: [], imports: [], reexports: [], entries: [], bindings: [] };
    if (data.length <= MAX_BLOB_BYTES) {
      const ff = parseFile(path, data.toString("utf8"));
      if (ff) stored = { lang: ff.lang, functions: ff.functions, fileCalls: ff.fileCalls, imports: ff.imports, reexports: ff.reexports, entries: ff.entries, defaultExport: ff.defaultExport, bindings: ff.bindings };
      this.parsed++;
    }
    this.remember(key, stored);
    this.put.run(key, JSON.stringify(stored));
    return blob;
  }

  facts(path: string, blob: string): FileFacts {
    const key = this.key(path, blob);
    let stored = this.mem.get(key);
    if (!stored) {
      const row = this.get.get(key) as { facts: string } | undefined; // evicted, or never read: it's in the database
      if (!row) throw new Error(`facts for ${path}@${blob} were not loaded`);
      stored = JSON.parse(row.facts) as Stored;
      this.remember(key, stored);
    }
    return { ...stored, path, isTest: isTestPath(path) };
  }
}

export const wantedChange = (path: string | undefined, mode: string) => !!path && isSourcePath(path) && gitlog.isFileMode(mode);

export interface ReplayOptions {
  since?: string;
  progress?: (msg: string) => void;
  /** Only these paths (one app and its dependencies, #29). */
  scope?: (path: string) => boolean;
  /** Workspace package names → source module keys, so cross-package calls resolve. */
  aliases?: Map<string, string>;
}

export async function replay(repo: string, db: DB, opts: ReplayOptions = {}): Promise<ReplayStats> {
  try {
    return await replayInner(repo, db, opts);
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK"); // keep the last good history rather than half of a new one
    throw e;
  }
}

async function replayInner(repo: string, db: DB, opts: ReplayOptions): Promise<ReplayStats> {
  const inScope = opts.scope ?? (() => true);
  const source = (p: string | undefined): p is string => !!p && isSourcePath(p) && inScope(p);
  const t0 = Date.now();
  const say = opts.progress ?? (() => {});
  const meta = getMeta(db);
  // Without --since, keep the window the last replay used.
  const sinceLabel = opts.since ?? meta.replay_since ?? DEFAULT_SINCE;
  const since = sinceLabel === "all" ? undefined : sinceLabel;
  const stats: ReplayStats = { commits: 0, events: 0, parsed: 0, resumed: false, since: sinceLabel, seconds: 0 };
  const done = () => ({ ...stats, seconds: Math.round((Date.now() - t0) / 10) / 100 });

  // Follow the default branch, not whatever is checked out: a feature branch's commits aren't history yet.
  const ref = gitlog.mainRef(repo) ?? "HEAD";
  const head = gitlog.revParse(repo, ref);
  if (!head) return done();
  let resumeFrom: string | null = null;
  if (meta.replay_since === sinceLabel && meta.replay_head) {
    if (meta.replay_head === head) return done();
    if (gitlog.isAncestor(repo, meta.replay_head, head)) resumeFrom = meta.replay_head;
  }

  const cache = new FactsCache(repo, db);
  let links = new LinkIndex(opts.aliases);
  const snaps = new Map<string, Snap>(); // live functions by current id
  let idx = 0;
  let nextLid = 1;

  const insCommit = db.prepare("INSERT OR REPLACE INTO commits VALUES (?,?,?,?,?,?,?,?)");
  const insLineage = db.prepare("INSERT INTO lineages VALUES (?, ?, 1)");
  const moveLineage = db.prepare("UPDATE lineages SET fid = ? WHERE lid = ?");
  const endLineage = db.prepare("UPDATE lineages SET alive = 0 WHERE lid = ?");
  const insEvent = db.prepare("INSERT OR REPLACE INTO fn_events VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");

  const snapOf = (fid: string, lid: number): Snap => snapAt(links, fid, lid);
  const event = (s: Snap, changes: string[], renamedFrom: string | null = null) => {
    insEvent.run(
      s.lid, idx, s.fid, JSON.stringify(changes), renamedFrom, s.kind, s.signature, s.bodyHash, s.implHash, s.lines,
      s.hasDoc ? 1 : 0, s.exported ? 1 : 0, s.nested ? 1 : 0, JSON.stringify(s.tests), JSON.stringify(gapsOf(s)),
    );
    stats.events++;
  };
  const loadTree = (commit: string) => {
    const tree = [...gitlog.lsTree(repo, commit)].filter(([p, [, mode]]) => wantedChange(p, mode) && inScope(p));
    cache.load(tree.map(([p, [blob]]) => [p, blob]));
    for (const [p, [blob]] of tree) links.set(p, cache.facts(p, blob));
    links.flush();
  };
  const allIds = () => sourceIds(links);

  db.exec("BEGIN");
  let log: gitlog.LoggedCommit[];
  if (resumeFrom) {
    // Rebuild the state at the last replayed commit from cache, then pick up the lineages where they were.
    loadTree(resumeFrom);
    const alive = new Map(
      (db.prepare("SELECT lid, fid FROM lineages WHERE alive = 1").all() as { lid: number; fid: string }[]).map((r) => [
        r.fid,
        r.lid,
      ]),
    );
    const ids = allIds();
    if (ids.length === alive.size && ids.every((id) => alive.has(id))) {
      stats.resumed = true;
      for (const id of ids) {
        const last = db
          .prepare("SELECT tests FROM fn_events WHERE lid = ? ORDER BY idx DESC LIMIT 1")
          .get(alive.get(id)!) as { tests: string };
        snaps.set(id, { ...snapOf(id, alive.get(id)!), tests: JSON.parse(last.tests) });
      }
      idx = (db.prepare("SELECT MAX(idx) AS m FROM commits").get() as { m: number }).m;
      nextLid = (db.prepare("SELECT MAX(lid) AS m FROM lineages").get() as { m: number }).m + 1;
      log = gitlog.firstParentLog(repo, [`${resumeFrom}..${head}`]);
    } else {
      resumeFrom = null; // stored state doesn't match the tree: start over
    }
  }
  if (!stats.resumed) {
    db.exec("DELETE FROM commits; DELETE FROM lineages; DELETE FROM fn_events;");
    log = gitlog.firstParentLog(repo, [head], since);
    const base = log.length ? (log[0].parents[0] ?? null) : head;
    links = new LinkIndex(opts.aliases); // a failed resume may have loaded a tree
    snaps.clear();
    if (base) {
      loadTree(base);
      const info = gitlog.commitInfo(repo, base);
      insCommit.run(0, info.sha, info.time, info.author, info.subject, gitlog.isFix(info.subject) ? 1 : 0, 0, 0);
      for (const id of allIds()) {
        const s = snapOf(id, nextLid++);
        insLineage.run(s.lid, id);
        snaps.set(id, s);
        event(s, ["baseline"]);
      }
    }
  }
  say(`${stats.resumed ? "continuing" : "replaying"} ${log!.length} commits (${sinceLabel === "all" ? "all history" : `since ${sinceLabel}`})`);

  const needed: [string, string][] = [];
  for (const c of log!) for (const ch of c.changes) if (ch.status !== "D" && wantedChange(ch.path, ch.mode) && inScope(ch.path)) needed.push([ch.path, ch.blob]);
  await cache.preload(needed, say);
  cache.load(needed, say);

  for (const c of log!) {
    idx++;
    const changes: FileChange[] = [];
    for (const ch of c.changes) {
      const from = ch.status === "R" && source(ch.from) ? ch.from : undefined;
      if (!source(ch.path)) {
        if (from) changes.push({ path: from, facts: null }); // renamed to something we don't index
        continue;
      }
      const gone = ch.status === "D" || !gitlog.isFileMode(ch.mode);
      changes.push({ path: ch.path, from, facts: gone ? null : cache.facts(ch.path, ch.blob) });
    }
    const { events, files } = applyStep(links, snaps, changes, () => nextLid++);
    for (const e of events) {
      if (e.kind === "added") {
        insLineage.run(e.after.lid, e.after.fid);
        event(e.after, e.changes);
      } else if (e.kind === "removed") {
        event(e.before, e.changes);
        endLineage.run(e.before.lid);
      } else if (e.kind === "renamed") {
        event(e.after, e.changes, e.before.fid);
        moveLineage.run(e.after.fid, e.after.lid);
      } else {
        event(e.after, e.changes);
      }
    }
    insCommit.run(idx, c.sha, c.time, c.author, c.subject, gitlog.isFix(c.subject) ? 1 : 0, c.parents.length > 1 ? 1 : 0, files);
    stats.commits++;
  }

  stats.parsed = cache.parsed;
  setMeta(db, { replay_head: head, replay_since: sinceLabel, replay_ref: ref });
  db.exec("COMMIT");
  return done();
}
