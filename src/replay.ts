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

import * as gitlog from "./gitlog.ts";
import { LinkIndex } from "./links.ts";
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

interface Snap {
  lid: number;
  fid: string;
  kind: string;
  signature: string;
  bodyHash: string;
  implHash: string;
  lines: number;
  hasDoc: boolean;
  exported: boolean;
  nested: boolean;
  tests: string[];
}

type Stored = Omit<FileFacts, "path" | "isTest">;

export function gapsOf(s: Pick<Snap, "exported" | "nested" | "tests" | "hasDoc" | "kind">): string[] {
  const isPublic = s.exported && !s.nested;
  const gaps: string[] = [];
  if (isPublic && !s.tests.length) gaps.push("no-tests");
  if (isPublic && !s.hasDoc && s.kind !== "component") gaps.push("no-doc");
  return gaps;
}

function diff(a: Snap, b: Snap): string[] {
  const out: string[] = [];
  if (a.bodyHash !== b.bodyHash) out.push("body");
  if (a.signature !== b.signature) out.push("signature");
  if (a.hasDoc !== b.hasDoc) out.push(b.hasDoc ? "doc-added" : "doc-removed");
  if (a.exported !== b.exported) out.push(b.exported ? "exported" : "unexported");
  const before = new Set(a.tests);
  const after = new Set(b.tests);
  if (b.tests.some((t) => !before.has(t))) out.push("tests-added");
  if (a.tests.some((t) => !after.has(t))) out.push("tests-lost");
  return out;
}

class FactsCache {
  private mem = new Map<string, Stored>();
  parsed = 0;
  private get: ReturnType<DB["prepare"]>;
  private put: ReturnType<DB["prepare"]>;

  private repo: string;

  constructor(repo: string, db: DB) {
    this.repo = repo;
    this.get = db.prepare("SELECT facts FROM blob_facts WHERE key = ?");
    this.put = db.prepare("INSERT OR REPLACE INTO blob_facts VALUES (?, ?)");
  }

  private key = (path: string, blob: string) => `${langFor(path)}:${blob}`;

  /** Make sure facts for every (path, blob) are in memory: from memory, the database, or a fresh parse. */
  load(items: Iterable<[string, string]>, say?: (msg: string) => void) {
    const missing = new Map<string, string>(); // key → a path with that blob, for its language
    for (const [path, blob] of items) {
      const key = this.key(path, blob);
      if (this.mem.has(key) || missing.has(key)) continue;
      const row = this.get.get(key) as { facts: string } | undefined;
      if (row) this.mem.set(key, JSON.parse(row.facts));
      else missing.set(key, path);
    }
    if (!missing.size) return;
    const t0 = Date.now();
    say?.(`parsing ${missing.size} file versions`);
    const blobs = [...new Set([...missing.keys()].map((k) => k.slice(k.indexOf(":") + 1)))];
    const contents = gitlog.readBlobs(this.repo, blobs);
    const every = Math.max(500, Math.ceil(missing.size / 10));
    let n = 0;
    for (const [key, path] of missing) {
      if (++n % every === 0) say?.(`  ${n}/${missing.size} parsed (${Math.round((Date.now() - t0) / 1000)}s)`);
      const data = contents.get(key.slice(key.indexOf(":") + 1));
      let stored: Stored = { lang: langFor(path)!, functions: [], fileCalls: [], imports: [] };
      if (data && data.length <= MAX_BLOB_BYTES) {
        const ff = parseFile(path, data.toString("utf8"));
        if (ff) stored = { lang: ff.lang, functions: ff.functions, fileCalls: ff.fileCalls, imports: ff.imports };
        this.parsed++;
      }
      this.mem.set(key, stored);
      this.put.run(key, JSON.stringify(stored));
    }
  }

  facts(path: string, blob: string): FileFacts {
    const stored = this.mem.get(this.key(path, blob));
    if (!stored) throw new Error(`facts for ${path}@${blob} were not loaded`);
    return { ...stored, path, isTest: isTestPath(path) };
  }
}

const wantedChange = (path: string | undefined, mode: string) => !!path && isSourcePath(path) && gitlog.isFileMode(mode);

export function replay(
  repo: string,
  db: DB,
  opts: { since?: string; progress?: (msg: string) => void } = {},
): ReplayStats {
  try {
    return replayInner(repo, db, opts);
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK"); // keep the last good history rather than half of a new one
    throw e;
  }
}

function replayInner(
  repo: string,
  db: DB,
  opts: { since?: string; progress?: (msg: string) => void },
): ReplayStats {
  const t0 = Date.now();
  const say = opts.progress ?? (() => {});
  const meta = getMeta(db);
  // Without --since, keep the window the last replay used.
  const sinceLabel = opts.since ?? meta.replay_since ?? DEFAULT_SINCE;
  const since = sinceLabel === "all" ? undefined : sinceLabel;
  const stats: ReplayStats = { commits: 0, events: 0, parsed: 0, resumed: false, since: sinceLabel, seconds: 0 };
  const done = () => ({ ...stats, seconds: Math.round((Date.now() - t0) / 10) / 100 });

  const head = gitlog.head(repo);
  if (!head) return done();
  let resumeFrom: string | null = null;
  if (meta.replay_since === sinceLabel && meta.replay_head) {
    if (meta.replay_head === head) return done();
    if (gitlog.isAncestor(repo, meta.replay_head, head)) resumeFrom = meta.replay_head;
  }

  const cache = new FactsCache(repo, db);
  let links = new LinkIndex();
  const snaps = new Map<string, Snap>(); // live functions by current id
  let idx = 0;
  let nextLid = 1;

  const insCommit = db.prepare("INSERT OR REPLACE INTO commits VALUES (?,?,?,?,?,?,?,?)");
  const insLineage = db.prepare("INSERT INTO lineages VALUES (?, ?, 1)");
  const moveLineage = db.prepare("UPDATE lineages SET fid = ? WHERE lid = ?");
  const endLineage = db.prepare("UPDATE lineages SET alive = 0 WHERE lid = ?");
  const insEvent = db.prepare("INSERT OR REPLACE INTO fn_events VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");

  const snapOf = (fid: string, lid: number): Snap => {
    const { fn } = links.entry(fid)!;
    return {
      lid, fid, kind: fn.kind, signature: fn.signature, bodyHash: fn.bodyHash, implHash: fn.implHash,
      lines: fn.end - fn.start + 1, hasDoc: fn.hasDoc, exported: fn.exported, nested: fn.nested,
      tests: links.testedBy(fid),
    };
  };
  const event = (s: Snap, changes: string[], renamedFrom: string | null = null) => {
    insEvent.run(
      s.lid, idx, s.fid, JSON.stringify(changes), renamedFrom, s.kind, s.signature, s.bodyHash, s.implHash, s.lines,
      s.hasDoc ? 1 : 0, s.exported ? 1 : 0, s.nested ? 1 : 0, JSON.stringify(s.tests), JSON.stringify(gapsOf(s)),
    );
    stats.events++;
  };
  const loadTree = (commit: string) => {
    const tree = [...gitlog.lsTree(repo, commit)].filter(([p, [, mode]]) => wantedChange(p, mode));
    cache.load(tree.map(([p, [blob]]) => [p, blob]));
    for (const [p, [blob]] of tree) links.set(p, cache.facts(p, blob));
    links.flush();
  };
  const allIds = () => [...links.paths()].flatMap((p) => (links.facts(p)!.isTest ? [] : links.idsOf(p)));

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
    links = new LinkIndex(); // a failed resume may have loaded a tree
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
  for (const c of log!) for (const ch of c.changes) if (ch.status !== "D" && wantedChange(ch.path, ch.mode)) needed.push([ch.path, ch.blob]);
  cache.load(needed, say);

  for (const c of log!) {
    idx++;
    const affected = new Set<string>();
    const before = new Map<string, string[]>();
    const touch = (p: string) => {
      if (!before.has(p)) before.set(p, links.facts(p) && !links.facts(p)!.isTest ? links.idsOf(p) : []);
      affected.add(p);
    };
    for (const ch of c.changes) {
      if (ch.status === "R" && ch.from && isSourcePath(ch.from)) {
        touch(ch.from);
        links.set(ch.from, null);
      }
      if (!isSourcePath(ch.path)) continue;
      touch(ch.path);
      if (ch.status === "D" || !gitlog.isFileMode(ch.mode)) links.set(ch.path, null);
      else links.set(ch.path, cache.facts(ch.path, ch.blob));
    }
    const testsChanged = links.flush();

    const oldIds = new Set([...before.values()].flat());
    const newIds = new Set(
      [...affected].flatMap((p) => (links.facts(p) && !links.facts(p)!.isTest ? links.idsOf(p) : [])),
    );
    const removed = [...oldIds].filter((id) => !newIds.has(id));
    const added = [...newIds].filter((id) => !oldIds.has(id));

    // A function removed and one added with the same body, in the same commit, is a rename or move.
    const byImpl = (ids: string[], impl: (id: string) => string) => {
      const m = new Map<string, string[]>();
      for (const id of ids) m.set(impl(id), [...(m.get(impl(id)) ?? []), id]);
      return m;
    };
    const goneByImpl = byImpl(removed, (id) => snaps.get(id)!.implHash);
    const newByImpl = byImpl(added, (id) => links.entry(id)!.fn.implHash);
    const paired = new Set<string>();
    for (const [impl, gone] of goneByImpl) {
      const fresh = newByImpl.get(impl);
      if (gone.length !== 1 || fresh?.length !== 1) continue;
      const [from, to] = [gone[0], fresh[0]];
      const old = snaps.get(from)!;
      const s = snapOf(to, old.lid);
      const changes = ["renamed", ...diff(old, s).filter((x) => x !== "body" && x !== "signature")];
      event(s, changes, from);
      moveLineage.run(to, old.lid);
      snaps.delete(from);
      snaps.set(to, s);
      paired.add(from).add(to);
    }
    for (const id of removed) {
      if (paired.has(id)) continue;
      const s = snaps.get(id)!;
      event(s, ["removed"]);
      endLineage.run(s.lid);
      snaps.delete(id);
    }
    for (const id of added) {
      if (paired.has(id)) continue;
      const s = snapOf(id, nextLid++);
      insLineage.run(s.lid, id);
      snaps.set(id, s);
      event(s, ["added"]);
    }
    const kept = new Set([...newIds].filter((id) => oldIds.has(id)));
    for (const id of testsChanged) if (snaps.has(id) && !paired.has(id) && !added.includes(id)) kept.add(id);
    for (const id of kept) {
      const old = snaps.get(id)!;
      const s = snapOf(id, old.lid);
      const changes = diff(old, s);
      if (!changes.length) continue;
      event(s, changes);
      snaps.set(id, s);
    }
    insCommit.run(idx, c.sha, c.time, c.author, c.subject, gitlog.isFix(c.subject) ? 1 : 0, c.parents.length > 1 ? 1 : 0, affected.size);
    stats.commits++;
  }

  stats.parsed = cache.parsed;
  setMeta(db, { replay_head: head, replay_since: sinceLabel });
  db.exec("COMMIT");
  return done();
}
