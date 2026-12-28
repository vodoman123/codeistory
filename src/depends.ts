/**
 * What a result depends on: every file a test and the feature it proves import, however deep, and the settings and
 * data files any of them could read. A test result says something only while all of these are as they were.
 *
 * Swift and Kotlin import whole modules, not files, so there every app file in the language counts.
 */

import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadWorkspace } from "./apps.ts";
import * as gitlog from "./gitlog.ts";
import { importGraph } from "./links.ts";
import { isSourcePath } from "./parse.ts";
import type { DB } from "./store.ts";

export type Reach = (paths: string[]) => Set<string>;

let memo: { key: string; reach: Reach } | null = null;

/** Every indexed file these files use, themselves included. */
export function reachOf(repo: string, db: DB): Reach {
  const rows = db.prepare("SELECT c.path, c.blob, f.lang, f.is_test AS test, json_extract(c.facts, '$.imports') AS imports, json_extract(c.facts, '$.reexports') AS reexports FROM file_cache c JOIN files f ON f.path = c.path ORDER BY c.path").all() as { path: string; blob: string; lang: string; test: number; imports: string | null; reexports: string | null }[];
  const key = createHash("sha1").update(repo + rows.map((r) => `${r.path}:${r.blob}`).join("\n")).digest("hex");
  if (memo?.key === key) return memo.reach;
  const graph = importGraph(rows.map((r) => ({ path: r.path, imports: JSON.parse(r.imports ?? "[]"), reexports: JSON.parse(r.reexports ?? "[]") })), loadWorkspace(repo, gitlog.listFiles(repo), isSourcePath).aliases);
  const native = new Map<string, string[]>();
  for (const r of rows) if (!r.test && (r.lang === "swift" || r.lang === "kotlin")) native.set(r.lang, [...(native.get(r.lang) ?? []), r.path]);
  const lang = new Map(rows.map((r) => [r.path, r.lang]));
  const reach: Reach = (paths) => {
    const out = new Set(paths);
    const queue = [...paths];
    while (queue.length) {
      const p = queue.pop()!;
      for (const d of [...(graph.get(p) ?? []), ...(native.get(lang.get(p) ?? "") ?? [])]) {
        if (out.has(d)) continue;
        out.add(d);
        queue.push(d);
      }
    }
    return out;
  };
  memo = { key, reach };
  return reach;
}

// what running code reads that isn't code: packages, settings, schemas, seed data. Not prose, styles or pictures.
const DATA = /(\.(json|jsonc|json5|ya?ml|toml|sql|prisma|graphql|gql|proto|ini|cfg|conf|properties|lock|lockb|gradle|plist|csv|tsv)|(^|\/)(requirements[\w.-]*\.txt|Pipfile|Gemfile|Dockerfile|Procfile|go\.(mod|sum)|\.env[\w.-]*))$/;
const OURS = /^(reqs\/|\.github\/|\.vscode\/|\.claude|codeistory\.)|(^|\/)codeistory\./;

const hashes = new Map<string, { stamp: string; hash: string }>(); // by path, while size and date stay the same

/** The settings and data files git tracks, as they are now. */
export function dataFiles(repo: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of gitlog.git(repo, ["ls-files", "-z"], false).split("\0").filter((f) => DATA.test(f) && !OURS.test(f))) {
    try {
      const st = statSync(join(repo, p));
      // a big file by its size and date: reading it on every look would cost more than a needless re-run
      const stamp = `${st.size}@${st.mtimeMs}`;
      const full = join(repo, p);
      let h = hashes.get(full);
      if (h?.stamp !== stamp) hashes.set(full, (h = { stamp, hash: st.size > 500_000 ? stamp : createHash("sha1").update(readFileSync(full)).digest("hex").slice(0, 12) }));
      out[p] = h.hash;
    } catch {} // deleted: missing from the list, which is a change
  }
  return out;
}

/** The first of these files to have changed on disk after a moment (ms), if any did. */
export function changedAfter(repo: string, paths: Iterable<string>, ms: number): string | null {
  for (const p of paths) {
    try {
      if (statSync(join(repo, p)).mtimeMs > ms) return p;
    } catch {
      return p;
    }
  }
  return null;
}
