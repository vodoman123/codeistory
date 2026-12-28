/** SQLite store at <repo>/.codeistory/index.db. The folder ignores itself, so the repo stays clean. */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";

export type DB = DatabaseSync;

const SCHEMA_VERSION = "23"; // bump whenever parse output or the schema changes, to drop stale cache

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

-- Expensive per-file work, reused while the content (and for blame, the history) is unchanged.
CREATE TABLE IF NOT EXISTS file_cache (
  path TEXT PRIMARY KEY,
  blob TEXT NOT NULL,          -- git blob hash of the working-tree content
  facts TEXT NOT NULL,         -- parse result (json)
  blame_key TEXT,              -- blob + last commit touching the path
  blame TEXT                   -- per-line sha indexes + sha table (json)
);

CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY,
  lang TEXT, is_test INTEGER, lines INTEGER,
  commits INTEGER, fix_commits INTEGER, last_commit_time INTEGER,
  owners TEXT,                 -- json list from CODEOWNERS
  top_authors TEXT,            -- json [[author, lines]]
  cov_lines INTEGER, cov_hit INTEGER   -- NULL when no report covers the file
);

CREATE TABLE IF NOT EXISTS functions (
  id TEXT PRIMARY KEY,         -- path::qualified.name
  path TEXT, name TEXT, short TEXT, kind TEXT,
  start INTEGER, end INTEGER, signature TEXT, body_hash TEXT,
  has_doc INTEGER, exported INTEGER,
  commits INTEGER,             -- distinct commits behind its current lines
  fix_commits INTEGER,         -- of those, how many look like fixes
  last_changed INTEGER, first_seen INTEGER,
  uncommitted_lines INTEGER,
  top_authors TEXT,            -- json [[author, lines]]
  cov_lines INTEGER, cov_hit INTEGER,
  tests TEXT,                  -- json list of test files that reference it
  callers INTEGER,             -- functions in other files that call it
  callees TEXT,                -- json list of function ids it calls
  gaps TEXT                    -- json list of gap codes
);
CREATE INDEX IF NOT EXISTS functions_path ON functions(path);

-- Tickets (#19): PRs, issues and tracker keys linked to changes by explicit reference. Kept across schema resets
-- like inferences: they come from a network fetch and don't depend on how code is parsed.
CREATE TABLE IF NOT EXISTS tickets (key TEXT PRIMARY KEY, source TEXT, title TEXT, body TEXT, url TEXT, labels TEXT, state TEXT);
CREATE TABLE IF NOT EXISTS change_tickets (sha TEXT, key TEXT, how TEXT, PRIMARY KEY (sha, key));

-- What cis noticed found (src/noticed.ts): decisions turned round while the tests ran. Kept across schema changes:
-- each is a test run's worth of work, and it only counts while the function's text is the same (hash).
CREATE TABLE IF NOT EXISTS noticed (fid TEXT, hash TEXT, line INTEGER, cond TEXT, outcome TEXT, at INTEGER, PRIMARY KEY (fid, line, cond));

-- The inferred layer (#37): what a model wrote, with verified citations. Separate from the facts, keyed by
-- the target's content hash and the prompt version, so it's never stale and never mistaken for a fact.
-- A model's verdict on one requirement criterion (#62), for the code and captures it was made against (basis).
-- Kept across schema changes, like inferences.
CREATE TABLE IF NOT EXISTS req_verdicts (req TEXT, criterion TEXT, basis TEXT, verdict TEXT, reason TEXT, citations TEXT, model TEXT, created_at INTEGER);
CREATE INDEX IF NOT EXISTS req_verdicts_key ON req_verdicts(req, criterion, basis);

-- Blame by file (blob + last commit), kept across schema changes: it depends on git, not on codeistory's version,
-- and re-blaming a large repo is most of a first index.
CREATE TABLE IF NOT EXISTS blame_cache (path TEXT PRIMARY KEY, blame_key TEXT, blame TEXT);

-- Tests that drive an entry point from outside: over HTTP, a browser, a tRPC client (src/httptests.ts).
CREATE TABLE IF NOT EXISTS entry_tests (app TEXT, label TEXT, path TEXT, test TEXT);

-- Search (src/search.ts): what code says and what it means, ranked by FTS5.
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(
  kind UNINDEXED, ref UNINDEXED, path UNINDEXED, line UNINDEXED,
  name, meaning, docs, strings, code, place,
  tokenize = "porter unicode61"
);

CREATE TABLE IF NOT EXISTS inferences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT, target TEXT, content_hash TEXT, prompt_version TEXT, model TEXT,
  text TEXT, citations TEXT, confidence REAL, created_at INTEGER
);
CREATE INDEX IF NOT EXISTS inferences_target ON inferences(kind, target);

-- Coverage line by line and branch by branch (#33), for the health overlay on flows.
CREATE TABLE IF NOT EXISTS line_cov (path TEXT, line INTEGER, hits INTEGER, PRIMARY KEY (path, line));
CREATE TABLE IF NOT EXISTS branch_cov (
  path TEXT, line INTEGER,
  arms TEXT,                   -- json [hits per outcome] from LCOV; NULL from Cobertura (counts only)
  covered INTEGER, total INTEGER,
  PRIMARY KEY (path, line)
);

-- Docs that may be stale (#17): a doc comment older than its function's body, or a Markdown line that names a
-- function changed after it (or one that no longer exists).
CREATE TABLE IF NOT EXISTS stale_docs (
  doc_path TEXT, doc_line INTEGER,
  kind TEXT,                   -- comment (the function's own doc) | markdown
  fid TEXT,                    -- the function (NULL when removed)
  name TEXT,
  doc_time INTEGER, fn_time INTEGER, fn_sha TEXT, fn_subject TEXT,
  removed INTEGER
);

-- Indirect tests (#8): a function with no test of its own, reached (1-2 calls) from one that has tests.
CREATE TABLE IF NOT EXISTS indirect_tests (fid TEXT, via TEXT, steps INTEGER, PRIMARY KEY (fid, via));

-- Entry points per app (#31): where flows start.
CREATE TABLE IF NOT EXISTS entries (
  app TEXT, kind TEXT, label TEXT, path TEXT, line INTEGER,
  target_id TEXT,              -- the function the flow starts at, when named and indexed
  span_start INTEGER, span_end INTEGER,  -- an inline handler's lines (or a whole script)
  module INTEGER,
  url TEXT                     -- the label with its routers' mount prefixes, when they add any (#59)
);
CREATE INDEX IF NOT EXISTS entries_app ON entries(app);

-- Apps and packages (#29): every visual view works on one at a time.
CREATE TABLE IF NOT EXISTS apps (
  name TEXT PRIMARY KEY, dir TEXT, kind TEXT, lang TEXT, source TEXT,
  depends_on TEXT,             -- json: other workspace packages it depends on
  files INTEGER, functions INTEGER, untested INTEGER, gaps INTEGER
);

-- History, from replaying the default branch's first-parent chain (one row per PR merge or direct commit).
-- Parse results keyed by content, shared across every commit that holds the same file version.
CREATE TABLE IF NOT EXISTS blob_facts (key TEXT PRIMARY KEY, facts TEXT NOT NULL);  -- key = lang:blob

CREATE TABLE IF NOT EXISTS commits (
  idx INTEGER PRIMARY KEY,     -- 0 = the state before the replay window (baseline), then 1, 2, ... oldest first
  sha TEXT UNIQUE, time INTEGER, author TEXT, subject TEXT,
  is_fix INTEGER, is_merge INTEGER,
  files_changed INTEGER        -- source files this commit changed
);

-- A lineage is one function across renames and moves; its id follows the function.
CREATE TABLE IF NOT EXISTS lineages (lid INTEGER PRIMARY KEY, fid TEXT NOT NULL, alive INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS lineages_fid ON lineages(fid);

-- One row each time something about a function changed: its facts after the change, and what changed.
CREATE TABLE IF NOT EXISTS fn_events (
  lid INTEGER, idx INTEGER,
  fid TEXT,                    -- the function's id at that commit
  changes TEXT,                -- json: baseline | added | removed | renamed | body | signature |
                               --       doc-added | doc-removed | exported | unexported | tests-added | tests-lost
  renamed_from TEXT,
  kind TEXT, signature TEXT, body_hash TEXT, impl_hash TEXT, lines INTEGER,
  has_doc INTEGER, exported INTEGER, nested INTEGER,
  tests TEXT,                  -- json list of test files reaching it at that commit
  gaps TEXT,                   -- json; coverage isn't known for past commits, so no-tests and no-doc only
  PRIMARY KEY (lid, idx)
);
CREATE INDEX IF NOT EXISTS fn_events_idx ON fn_events(idx);
CREATE INDEX IF NOT EXISTS functions_short ON functions(short);
`;

export const dbPath = (repo: string) => join(repo, ".codeistory", "index.db");

/** A mistake the user can fix (unknown app, missing index): printed as a message, never a stack trace. */
export class UserError extends Error {}
export class NoIndexError extends UserError {}

export function connect(repo: string, create = false): DB {
  const path = dbPath(repo);
  if (!create && !existsSync(path)) throw new NoIndexError(`No index at ${path}. Run \`cis index\` first.`);
  mkdirSync(dirname(path), { recursive: true });
  const ignore = join(dirname(path), ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as { value: string } | undefined;
  // An index from another version of codeistory: rebuilding wipes it, so only `cis index` (create) may do that.
  // Anything else would read an empty index and report "nothing found".
  if (row && row.value !== SCHEMA_VERSION && !create) {
    db.close();
    throw new NoIndexError(`The index at ${path} was built by another version of codeistory. Run \`cis index\` to rebuild it.`);
  }
  if (row?.value !== SCHEMA_VERSION) {
    // Drop and recreate what's derived from the code, so new columns appear. What models wrote (inferences) and
    // the blame cache survive: neither depends on codeistory's version.
    const derived = ["file_cache", "files", "functions", "blob_facts", "apps", "entries", "line_cov", "branch_cov", "stale_docs", "indirect_tests", "search", "entry_tests", "commits", "lineages", "fn_events", "meta"];
    db.exec(derived.map((t) => `DROP TABLE IF EXISTS ${t};`).join(" "));
    db.exec(SCHEMA);
    db.prepare("INSERT OR REPLACE INTO meta VALUES ('schema', ?)").run(SCHEMA_VERSION);
  }
  return db;
}

export function setMeta(db: DB, values: Record<string, unknown>) {
  const stmt = db.prepare("INSERT OR REPLACE INTO meta VALUES (?, ?)");
  for (const [k, v] of Object.entries(values)) stmt.run(k, typeof v === "string" ? v : JSON.stringify(v));
}

export function getMeta(db: DB): Record<string, string> {
  const rows = db.prepare("SELECT key, value FROM meta").all() as { key: string; value: string }[];
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

/** Which run of the index this is, for what's kept in memory between reads. Not the time: two runs can share a second. */
export function indexRun(db: DB): string {
  return (db.prepare("SELECT value FROM meta WHERE key IN ('indexed_run', 'indexed_at') ORDER BY key DESC LIMIT 1").get() as { value: string } | undefined)?.value ?? "";
}
