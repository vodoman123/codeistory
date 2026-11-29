/** Git facts: tracked files, per-file commit history, and per-line blame. */

import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 1 << 30;

const FIX_MSG =
  /^(fix|hotfix|bugfix|revert)(\(.+?\))?!?:|\b(fix(e[sd])?|bug(fix)?|hotfix|revert(ed)?|regression|crash(es|ed)?|broken)\b/i;

export const isFix = (subject: string) => FIX_MSG.test(subject);

export interface Commit {
  sha: string;
  author: string;
  time: number;
  subject: string;
}

export const UNCOMMITTED = "0".repeat(40);

export function git(repo: string, args: string[], check = true): string {
  try {
    return execFileSync("git", ["-C", repo, ...args], { maxBuffer: MAX_BUFFER, stdio: ["ignore", "pipe", "pipe"] }).toString(
      "utf8",
    );
  } catch (e: any) {
    if (!check) return e.stdout?.toString("utf8") ?? "";
    throw new Error(`git ${args.join(" ")} failed: ${e.stderr?.toString().trim() ?? e.message}`);
  }
}

export const repoRoot = (path: string) => git(path, ["rev-parse", "--show-toplevel"]).trim();

export const head = (repo: string): string | null => git(repo, ["rev-parse", "--verify", "-q", "HEAD"], false).trim() || null;

/** Tracked files plus untracked ones that aren't ignored. */
export function listFiles(repo: string): string[] {
  const out = git(repo, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  return [...new Set(out.split("\0").filter(Boolean))].sort();
}

/** All commits reachable from HEAD, and for each path the commits that touched it (newest first). */
export function fileHistory(repo: string): { commits: Map<string, Commit>; byPath: Map<string, string[]> } {
  const commits = new Map<string, Commit>();
  const byPath = new Map<string, string[]>();
  if (!head(repo)) return { commits, byPath };
  const out = git(repo, ["log", "--no-merges", "--format=%x00%H%x1f%an%x1f%at%x1f%s", "--name-only"]);
  for (const chunk of out.split("\0")) {
    if (!chunk.trim()) continue;
    const nl = chunk.indexOf("\n");
    const header = nl < 0 ? chunk : chunk.slice(0, nl);
    const [sha, author, at, ...rest] = header.split("\x1f");
    commits.set(sha, { sha, author, time: Number(at), subject: rest.join("\x1f") });
    for (const name of (nl < 0 ? "" : chunk.slice(nl + 1)).split("\n")) {
      if (!name) continue;
      let list = byPath.get(name);
      if (!list) byPath.set(name, (list = []));
      list.push(sha);
    }
  }
  return { commits, byPath };
}

export interface Blame {
  lines: string[]; // index 0 = line 1: the sha that last changed it
  meta: Record<string, Commit>;
}

/** Blames the working tree, so uncommitted lines come back as UNCOMMITTED. */
export async function blame(repo: string, path: string): Promise<Blame> {
  let out = "";
  try {
    out = (await execFileAsync("git", ["-C", repo, "blame", "-w", "--line-porcelain", "--", path], { maxBuffer: MAX_BUFFER }))
      .stdout;
  } catch {
    return { lines: [], meta: {} }; // untracked file, or git refused
  }
  const lines: string[] = [];
  const meta: Record<string, Commit> = {};
  let sha = "";
  let author = "";
  let subject = "";
  let time = 0;
  for (const line of out.split("\n")) {
    if (line.startsWith("\t")) {
      lines.push(sha);
      meta[sha] ??= { sha, author, time, subject };
      continue;
    }
    const sp = line.indexOf(" ");
    const key = sp < 0 ? line : line.slice(0, sp);
    const val = sp < 0 ? "" : line.slice(sp + 1);
    if (key.length === 40 && /^[0-9a-f]+$/.test(key)) sha = key;
    else if (key === "author") author = val;
    else if (key === "author-time") time = Number(val);
    else if (key === "summary") subject = val;
  }
  return { lines, meta };
}
