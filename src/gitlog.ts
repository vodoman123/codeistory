/** Git facts: tracked files, per-file commit history, and per-line blame. */

import { AsyncLocalStorage } from "node:async_hooks";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_BUFFER = 1 << 30;

const FIX_MSG =
  /^(fix|hotfix|bugfix|revert)(\(.+?\))?!?:|\b(fix(e[sd])?|bug(fix)?|hotfix|revert(ed)?|regression|crash(es|ed)?|broken)\b/i;

// "fix typo", "fix lint", fix(docs): cosmetic fixes, not bugs in the code (#6)
const COSMETIC = /^(fix|chore|style)\((docs?|readme|typos?|lint|format(ting)?|ci|deps?|style)\)!?:|\bfix(e[sd])?\s+(a\s+|the\s+|some\s+)?(typos?|spelling|lint(ing)?|formatting|whitespace|indentation|comments?|docs?|documentation|readme|links?|ci|build|tests?\s+names?)\b/i;

export const isFix = (subject: string) => FIX_MSG.test(subject) && !COSMETIC.test(subject);

export interface Commit {
  sha: string;
  author: string;
  time: number;
  subject: string;
}

export const UNCOMMITTED = "0".repeat(40);

const looking = new AsyncLocalStorage<Map<string, string>>();
/**
 * Something that only reads, and asks git the same few things about the working tree over and over: each is asked once.
 * Never around anything that writes a file and reads it back.
 */
export const oneLook = <T>(work: () => T): T => (looking.getStore() ? work() : looking.run(new Map(), work));
const forever = new Map<string, string>(); // about commits by their full names: the answer can't change
const FULL = /^[0-9a-f]{40}(\^\{commit\})?$/;
const READS = new Set(["ls-files", "diff", "rev-parse", "merge-base"]);

function run(repo: string, args: string[]): string {
  const verb = args[0] === "-c" ? args[2] : args[0];
  const look = READS.has(verb) ? looking.getStore() : undefined;
  const fixed = (verb === "rev-parse" && args[1] === "--verify" && FULL.test(args.at(-1)!)) || (verb === "merge-base" && args.slice(1).filter((a) => !a.startsWith("--")).every((a) => FULL.test(a)));
  const key = look || fixed ? JSON.stringify([repo, args]) : "";
  const had = (fixed ? forever.get(key) : undefined) ?? look?.get(key);
  if (had !== undefined) return had;
  const out = execFileSync("git", ["-C", repo, ...args], { maxBuffer: MAX_BUFFER, stdio: ["ignore", "pipe", "pipe"] }).toString("utf8");
  if (fixed) {
    if (forever.size > 5000) forever.clear();
    forever.set(key, out);
  }
  look?.set(key, out);
  return out;
}
/** What git says, or null when it refuses. */
export function tryGit(repo: string, args: string[]): string | null {
  try {
    return run(repo, args).trim();
  } catch {
    return null;
  }
}

export function git(repo: string, args: string[], check = true): string {
  try {
    return run(repo, args);
  } catch (e: any) {
    if (!check) return e.stdout?.toString("utf8") ?? "";
    throw new Error(`git ${args.join(" ")} failed: ${e.stderr?.toString().trim() ?? e.message}`);
  }
}

/** What a repo's branches point at, read from its files: the same until one of them moves. Null when it can't be told that way. */
const dirs = new Map<string, [string, string] | null>();
function refsNow(repo: string): string | null {
  if (!dirs.has(repo)) {
    const [own, shared] = git(repo, ["rev-parse", "--absolute-git-dir", "--git-common-dir"], false).trim().split("\n");
    dirs.set(repo, own && shared && !existsSync(join(resolve(repo, shared), "reftable")) ? [own, resolve(repo, shared)] : null);
  }
  const d = dirs.get(repo);
  if (!d) return null;
  const read = (p: string) => {
    try {
      return readFileSync(p, "utf8").trim();
    } catch {
      return "";
    }
  };
  const at = read(join(d[0], "HEAD"));
  const origin = read(join(d[1], "refs/remotes/origin/HEAD"));
  if (!at) return null;
  let packed = "";
  try {
    const s = statSync(join(d[1], "packed-refs"), { bigint: true });
    packed = `${s.mtimeNs} ${s.size} ${s.ino}`;
  } catch {}
  const names = [at, origin, origin.replace("refs/remotes/origin/", "refs/heads/")].map((x) => x.replace(/^ref: /, "")).filter((x) => x.startsWith("refs/"));
  return [at, origin, packed, ...[...names, "refs/heads/main", "refs/heads/master", "refs/remotes/origin/main", "refs/remotes/origin/master"].map((n) => read(join(d[1], n)))].join("\n");
}
const known = new Map<string, { refs: string; value: unknown }>();
/** Work out something that only depends on where the branches point, once until one moves. */
export function whileRefsStay<T>(repo: string, what: string, work: () => T): T {
  const refs = refsNow(repo);
  if (refs === null) return work();
  const k = `${what}\t${repo}`;
  const had = known.get(k);
  if (had?.refs === refs) return had.value as T;
  const value = work();
  known.set(k, { refs, value });
  return value;
}

export const repoRoot = (path: string) => git(path, ["rev-parse", "--show-toplevel"]).trim();

export const head = (repo: string): string | null => whileRefsStay(repo, "head", () => git(repo, ["rev-parse", "--verify", "-q", "HEAD"], false).trim() || null);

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
    out = (await execFileAsync("git", ["-C", repo, "blame", "-w", "--porcelain", "--", path], { maxBuffer: MAX_BUFFER }))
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

// ---------------------------------------------------------------- replay plumbing

export interface Change {
  status: string; // A, M, D, T, R (rename), C (copy)
  path: string; // new path (or the deleted path for D)
  from?: string; // old path for R and C
  blob: string; // new blob ("0"*40 for D)
  mode: string; // new mode: 100644/100755 are files; 120000 symlinks and 160000 submodules are skipped
}

export interface LoggedCommit extends Commit {
  parents: string[];
  changes: Change[];
}

/** Strip git's C-style quoting from a path ("a\tb" or "caf\303\251"). */
function unquote(p: string): string {
  if (!p.startsWith('"')) return p;
  const bytes: number[] = [];
  const s = p.slice(1, -1);
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== "\\") {
      bytes.push(...Buffer.from(s[i]));
      continue;
    }
    const c = s[++i];
    if (/[0-7]/.test(c)) {
      bytes.push(parseInt(s.slice(i, i + 3), 8));
      i += 2;
    } else bytes.push(({ n: 10, t: 9, '"': 34, "\\": 92 } as Record<string, number>)[c] ?? c.charCodeAt(0));
  }
  return Buffer.from(bytes).toString("utf8");
}

/** Parse `--raw` diff lines (":100644 100644 <old> <new> M\tpath"). A new blob of all zeros means "in the working tree". */
function parseRaw(lines: string[]): Change[] {
  const changes: Change[] = [];
  for (const line of lines) {
    if (!line.startsWith(":")) continue;
    const tab = line.indexOf("\t");
    const [, mode, , blob, status] = line.slice(1, tab).split(" ");
    const paths = line.slice(tab + 1).split("\t").map(unquote);
    const s = status[0];
    if (s === "R" || s === "C") changes.push({ status: s, from: paths[0], path: paths[1], blob, mode });
    else changes.push({ status: s, path: paths[0], blob, mode });
  }
  return changes;
}

/**
 * Commits on the first-parent chain (oldest first), each with its diff against its first parent.
 * On a branch that merges PRs, each entry is one PR's whole change.
 */
export function firstParentLog(repo: string, range: string[], since?: string): LoggedCommit[] {
  const args = [
    "-c", "core.quotePath=false",
    "log", "--first-parent", "--reverse", "--diff-merges=first-parent", "--raw", "--no-abbrev", "-M",
    "--format=%x00%H%x1f%P%x1f%an%x1f%at%x1f%s",
  ];
  if (since) args.push(`--since=${since}`);
  const out = git(repo, [...args, ...range]);
  const commits: LoggedCommit[] = [];
  for (const chunk of out.split("\0")) {
    if (!chunk.trim()) continue;
    const [header, ...lines] = chunk.split("\n");
    const [sha, parents, author, at, ...rest] = header.split("\x1f");
    const changes = parseRaw(lines);
    commits.push({ sha, parents: parents ? parents.split(" ") : [], author, time: Number(at), subject: rest.join("\x1f"), changes });
  }
  return commits;
}

/** Every file at a commit: path → [blob, mode]. */
export function lsTree(repo: string, commit: string): Map<string, [string, string]> {
  const out = git(repo, ["ls-tree", "-r", "-z", commit]);
  const files = new Map<string, [string, string]>();
  for (const entry of out.split("\0")) {
    if (!entry) continue;
    const tab = entry.indexOf("\t");
    const [mode, type, blob] = entry.slice(0, tab).split(" ");
    if (type === "blob") files.set(entry.slice(tab + 1), [blob, mode]);
  }
  return files;
}

/** Read many blobs with one `git cat-file --batch` per chunk, instead of one process per file. */
export function readBlobs(repo: string, blobs: string[], chunk = 1000): Map<string, Buffer> {
  const result = new Map<string, Buffer>();
  for (let i = 0; i < blobs.length; i += chunk) {
    const part = blobs.slice(i, i + chunk);
    const out = execFileSync("git", ["-C", repo, "cat-file", "--batch"], {
      input: part.join("\n") + "\n",
      maxBuffer: MAX_BUFFER,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let pos = 0;
    while (pos < out.length) {
      const nl = out.indexOf(10, pos);
      const header = out.subarray(pos, nl).toString();
      pos = nl + 1;
      const [sha, type, size] = header.split(" ");
      if (type === "missing" || size === undefined) continue;
      const n = Number(size);
      result.set(sha, out.subarray(pos, pos + n));
      pos += n + 1; // content is followed by a newline
    }
  }
  return result;
}

/** git's empty tree: the "before" of a repository's first commit. */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export const isFileMode = (mode: string) => mode === "100644" || mode === "100755";

export const isAncestor = (repo: string, a: string, b: string): boolean => tryGit(repo, ["merge-base", "--is-ancestor", a, b]) !== null;

export function commitInfo(repo: string, sha: string): Commit {
  const [s, author, at, ...rest] = git(repo, ["log", "-1", "--format=%H%x1f%an%x1f%at%x1f%s", sha]).trim().split("\x1f");
  return { sha: s, author, time: Number(at), subject: rest.join("\x1f") };
}

/** Files changed from `base` to `head`, or to the working tree (tracked files only) when `head` is null. */
export function diffRaw(repo: string, base: string, head: string | null): Change[] {
  const args = ["-c", "core.quotePath=false", "diff", "--raw", "--no-abbrev", "-M", base];
  if (head) args.push(head);
  return parseRaw(git(repo, args).split("\n"));
}

export function untrackedFiles(repo: string): string[] {
  return git(repo, ["ls-files", "-z", "--others", "--exclude-standard"]).split("\0").filter(Boolean);
}

export const revParse = (repo: string, rev: string): string | null =>
  git(repo, ["rev-parse", "--verify", "-q", `${rev}^{commit}`], false).trim() || null;

export const mergeBase = (repo: string, a: string, b: string): string | null =>
  git(repo, ["merge-base", a, b], false).trim() || null;

export const currentBranch = (repo: string): string | null =>
  whileRefsStay(repo, "branch", () => {
    const b = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"], false).trim();
    return b && b !== "HEAD" ? b : null;
  });

/**
 * The ref the change map follows and branches are compared with: the local copy of the default branch if
 * there is one (it may hold commits not pushed yet), else origin's, else null (use HEAD).
 */
export const mainRef = (repo: string): string | null => whileRefsStay(repo, "main", () => findMain(repo));
function findMain(repo: string): string | null {
  const def = defaultBranch(repo);
  if (!def) return null;
  const local = def.replace(/^origin\//, "");
  return revParse(repo, local) ? local : def;
}

/** The branch PRs merge into: origin's HEAD if known, else a local main or master. */
export function defaultBranch(repo: string): string | null {
  const remote = git(repo, ["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"], false).trim();
  if (remote) return remote;
  for (const b of ["main", "master"]) if (revParse(repo, b)) return b;
  return null;
}

/** Lines added + deleted per path, from `base` to `head` (or the working tree). Binary files count 0. */
export function diffNumstat(repo: string, base: string, head: string | null): Map<string, number> {
  const args = ["-c", "core.quotePath=false", "diff", "--numstat", "-M", base];
  if (head) args.push(head);
  const out = new Map<string, number>();
  for (const line of git(repo, args).split("\n")) {
    const [a, d, ...rest] = line.split("\t");
    if (!rest.length) continue;
    let path = rest.join("\t");
    // renames print as "dir/{old => new}/f.ts" or "old => new"
    const brace = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(path);
    if (brace) path = (brace[1] + brace[3] + brace[4]).replace("//", "/");
    else if (path.includes(" => ")) path = path.split(" => ")[1];
    out.set(path, (Number(a) || 0) + (Number(d) || 0));
  }
  return out;
}

/** A file's content at a commit, or null if it isn't there. */
const shown = new Map<string, string | null>(); // a file at a commit, or at the one before it, never changes
export function showFile(repo: string, rev: string, path: string): string | null {
  if (!/^[0-9a-f]{40}\^?$/.test(rev)) return readAt(repo, rev, path);
  const k = `${rev}:${path}\t${repo}`;
  if (!shown.has(k)) {
    const text = readAt(repo, rev, path);
    if (text === null && !revParse(repo, rev)) return null; // the commit itself isn't here (yet)
    if (shown.size > 2000) shown.clear();
    shown.set(k, text);
  }
  return shown.get(k)!;
}
function readAt(repo: string, rev: string, path: string): string | null {
  try {
    return execFileSync("git", ["-C", repo, "show", `${rev}:${path}`], { stdio: ["ignore", "pipe", "ignore"] }).toString("utf8");
  } catch {
    return null;
  }
}
