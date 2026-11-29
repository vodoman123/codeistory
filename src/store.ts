/** SQLite store at <repo>/.codeistory/index.db. The folder ignores itself, so the repo stays clean. */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";

export type DB = DatabaseSync;

const SCHEMA_VERSION = "3"; // bump whenever parse output or the schema changes, to drop stale cache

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
CREATE INDEX IF NOT EXISTS functions_short ON functions(short);
`;

export const dbPath = (repo: string) => join(repo, ".codeistory", "index.db");

export class NoIndexError extends Error {}

export function connect(repo: string, create = false): DB {
  const path = dbPath(repo);
  if (!create && !existsSync(path)) throw new NoIndexError(`No index at ${path}. Run \`cis index\` first.`);
  mkdirSync(dirname(path), { recursive: true });
  const ignore = join(dirname(path), ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as { value: string } | undefined;
  if (row?.value !== SCHEMA_VERSION) {
    db.exec("DELETE FROM file_cache; DELETE FROM files; DELETE FROM functions;");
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
