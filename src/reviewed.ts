/**
 * What work done straight on the main branch is compared with. A branch is compared with where it started; on main
 * that's itself, so a commit would empty the page and nobody would ever be asked. Instead each answer given on main
 * leaves a note in reqs/agreed/settled.json, committed with the answers:
 *
 *   from    the commit it was compared with. While anything is still open, that's what it goes on being compared with.
 *   trees   once nothing is open: what the files were. A commit that has this note and those files is the one that was
 *           reviewed, and the next change is compared with it. One that slipped something else in isn't: `from` holds.
 *
 * With no note, a project started with cis new is compared with the commit its requirements were added in, before any
 * code, until someone answers; any other is compared with itself, as before. Teams that merge reviewed branches never
 * write the note, as it's only written on main.
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const FILE = "reqs/agreed/settled.json";
const git = (repo: string, args: string[], env: Record<string, string> = {}): string | null => {
  try {
    return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, ...env } });
  } catch {
    return null;
  }
};
/** Every file but the answers themselves, by content. */
const treeOf = (repo: string, tree: string): string | null => {
  const ls = git(repo, ["ls-tree", "-r", "--full-tree", tree]);
  return ls === null ? null : createHash("sha1").update(ls.split("\n").filter((l) => l && !l.includes("\treqs/agreed/")).join("\n")).digest("hex");
};
/** The same for the files as they are now, committed or not, with and without the ones git doesn't know yet (a note left lying around may never be committed). Doesn't touch the index. */
function treesNow(repo: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), "cis-tree-"));
  try {
    const index = join(dir, "index");
    const own = resolve(repo, (git(repo, ["rev-parse", "--git-path", "index"]) ?? "").trim());
    if (existsSync(own)) cpSync(own, index); // so that only what changed is read
    const env = { GIT_INDEX_FILE: index };
    const trees = ["-u", "-A"].map((which) => {
      const t = git(repo, ["add", which, "."], env) === null ? null : git(repo, ["write-tree"], env)?.trim();
      return t ? treeOf(repo, t) : null;
    });
    return [...new Set(trees.filter((t) => t !== null))];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function settle(repo: string, from: string, done: boolean): void {
  const trees = done ? treesNow(repo) : [];
  mkdirSync(join(repo, "reqs", "agreed"), { recursive: true });
  writeFileSync(join(repo, FILE), `${JSON.stringify({ at: new Date().toISOString(), from, ...(trees.length ? { trees } : {}) }, null, 2)}\n`);
}

const found = new Map<string, { sha: string; at: string } | null>(); // what a commit's history says never changes
/** The commit on main that what's there now is to be compared with; null when there's no telling. */
export function lastReviewed(repo: string, head: string): { sha: string; at: string } | null {
  const key = `${repo} ${head}`;
  if (!found.has(key)) found.set(key, look(repo, head));
  return found.get(key)!;
}
function look(repo: string, head: string): { sha: string; at: string } | null {
  const log = (...args: string[]) => (git(repo, ["log", "--first-parent", "--format=%H %cs", ...args]) ?? "").trim().split("\n").filter(Boolean).map((l) => ({ sha: l.slice(0, 40), at: l.slice(41) }));
  for (const c of log("-20", head, "--", FILE)) {
    try {
      const said = JSON.parse(git(repo, ["show", `${c.sha}:${FILE}`]) ?? "") as { from: string; trees?: string[] };
      if (said.trees?.includes(treeOf(repo, c.sha) ?? "")) return c;
      if (/^[0-9a-f]{40}$/.test(said.from) && git(repo, ["merge-base", "--is-ancestor", said.from, head]) !== null) return { sha: said.from, at: git(repo, ["log", "-1", "--format=%cs", said.from])!.trim() };
    } catch {}
  }
  const start = log("--diff-filter=A", head, "--", "reqs/journeys.json").at(-1);
  return start && !log("-1", `${start.sha}..${head}`, "--", "reqs/agreed").length ? start : null;
}
