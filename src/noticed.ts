/**
 * Would a test notice? Coverage says a line ran, not that any test would fail if it did the wrong thing.
 *
 * For each decision in a function (an if, an else-if, a guard, a ternary, a comparison it returns), make it go the other way and run the
 * tests. If they still pass, nothing checks that decision: a bug there would ship.
 *
 * All of it happens in a copy of the repo; the real files are never written. Three runs keep the answer honest:
 * the untouched copy must pass, a file broken on purpose must fail (or the tests run some other copy of the
 * code, such as an installed package or a container), and the untouched copy must pass again at the end.
 */

import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, sep } from "node:path";
import type { Node } from "web-tree-sitter";
import { langFor, parseTree } from "./parse.ts";
import { UserError, type DB } from "./store.ts";
import { findFunctions } from "./views.ts";

export type Outcome = "noticed" | "hung" | "not noticed" | "couldn't check";

export interface Decision {
  fid: string;
  path: string;
  line: number;
  text: string; // the condition, on one line
  from: number; // where the condition is in the file
  to: number;
}
export interface Checked extends Decision {
  outcome: Outcome;
}
export interface NoticedReport {
  test: string;
  results: Checked[];
  left: number; // decisions not tried, over the limit
  skipped: number; // conditions with no opposite, like Swift's `if let`
  reliable: boolean; // the untouched copy still passed at the end
  seconds: number;
}

const DECISIONS = new Set(["if_statement", "if_expression", "elif_clause", "guard_statement", "ternary_expression", "conditional_expression"]);

/** A yes or no made of comparisons (`day > last && !closed`), so that its opposite is one too. `a || b` can be a value: that isn't. */
function yesOrNo(n: Node | null): boolean {
  if (!n) return false;
  if (n.type === "parenthesized_expression") return n.namedChildren.length === 1 && yesOrNo(n.namedChildren[0]);
  if (n.type === "comparison_operator" || n.type === "not_operator") return true;
  if (n.type === "unary_expression") return n.text.startsWith("!");
  if (n.type !== "binary_expression" && n.type !== "boolean_operator") return false;
  const op = n.childForFieldName("operator")?.text ?? "";
  if (/^(?:[<>]=?|[=!]==?|in|instanceof)$/.test(op)) return true;
  return /^(?:&&|\|\||and|or)$/.test(op) && yesOrNo(n.childForFieldName("left")) && yesOrNo(n.childForFieldName("right"));
}
/** What a function gives back, when that's the decision itself: `return day > last`, `(d) => d.at < now`. */
function givenBack(n: Node): Node | null {
  const v = n.type === "return_statement" ? n.namedChildren.find((c) => c && c.type !== "comment") : n.type === "arrow_function" ? n.childForFieldName("body") : null;
  return v && yesOrNo(v) ? v : null;
}

/** The conditions in some of a file's functions that can be turned round. */
export function decisions(path: string, source: string, fns: { id: string; start: number; end: number }[]): { found: Decision[]; skipped: number } {
  const swift = langFor(path) === "swift";
  const tree = parseTree(path, source);
  const found: Decision[] = [];
  let skipped = 0;
  // the innermost of the functions asked for
  const inOne = (n: Node) => fns.filter((f) => f.start <= n.startPosition.row + 1 && n.startPosition.row + 1 <= f.end).sort((a, b) => a.end - a.start - (b.end - b.start))[0];
  const walk = (n: Node) => {
    const given = givenBack(n);
    const its = given && !given.hasError ? inOne(n) : null;
    if (given && its) found.push({ fid: its.id, path, line: given.startPosition.row + 1, text: given.text.replace(/\s+/g, " "), from: given.startIndex, to: given.endIndex });
    if (DECISIONS.has(n.type)) {
      const fn = inOne(n);
      if (fn) {
        // Python's `a if test else b` doesn't name its parts
        let conds = n.type === "conditional_expression" ? [n.namedChildren[1]] : n.childrenForFieldName("condition");
        conds = conds.filter((c) => c && c.isNamed);
        let c = conds.length === 1 ? conds[0] : null;
        if (c?.type === "parenthesized_expression" && c.namedChildren.length === 1) c = c.namedChildren[0];
        const binds = swift && !!c && (/^\s*(?:let|var|case)\b|#(?:un)?available/.test(source.slice(n.startIndex, c.endIndex).replace(/^(?:if|guard)\b/, "")) || /binding|pattern|availability/.test(c.type));
        if (c && !binds && !c.hasError) found.push({ fid: fn.id, path, line: c.startPosition.row + 1, text: c.text.replace(/\s+/g, " "), from: c.startIndex, to: c.endIndex });
        else skipped++;
      }
    }
    for (const c of n.namedChildren) if (c) walk(c);
  };
  if (tree) walk(tree.rootNode);
  tree?.delete();
  return { found, skipped };
}

/** The file with one condition turned round. */
export function flipped(source: string, d: Decision): string {
  const cond = source.slice(d.from, d.to);
  return source.slice(0, d.from) + (langFor(d.path) === "python" ? `(not (${cond}))` : `(!(${cond}))`) + source.slice(d.to);
}

/** A compiler's own error about this file, which says nothing about the tests. */
function didNotBuild(output: string, path: string): boolean {
  const file = basename(path).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^e: .*${file}|${file}[:(]\\d+[:,]\\d+\\)?(?::| -)? ?error\\b`, "m").test(output);
}

export interface Run {
  ok: boolean;
  hung: boolean;
  output: string;
  ms: number;
}

/** Run the test command in the copy, and everything it started stops with it. */
export function run(command: string, cwd: string, timeout: number, env: Record<string, string> = {}): Promise<Run> {
  return new Promise((done) => {
    const at = Date.now();
    // Python would reuse compiled files between edits made in the same second
    const child = spawn(command, { cwd, shell: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", CI: process.env.CI ?? "1", NODE_TEST_CONTEXT: undefined, ...env } });
    let output = "";
    let hung = false;
    const keep = (b: Buffer) => (output = (output + b).slice(-200_000));
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const stop = () => {
      try {
        if (process.platform === "win32") child.kill();
        else process.kill(-child.pid!, "SIGKILL");
      } catch {} // already gone
    };
    const timer = setTimeout(() => ((hung = true), stop()), timeout);
    process.once("exit", stop);
    let over = false;
    const end = (ok: boolean) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      process.removeListener("exit", stop);
      stop(); // a server the tests left running would hold on to its port
      done({ ok: ok && !hung, hung, output, ms: Date.now() - at });
    };
    child.on("error", (e) => ((output += e.message), end(false)));
    child.on("close", (code) => end(code === 0));
    child.on("exit", (code) => setTimeout(() => end(code === 0), 500)); // something it started may keep the pipe open
  });
}

/**
 * Installed packages, in one go: a Mac's disk can share a whole folder at once, many times sooner than file by file.
 * Node has no way to ask for it, and the perl every Mac has does. Where it can't be done, nothing is written.
 */
export function cloneFolder(from: string, to: string): boolean {
  if (process.platform !== "darwin" || existsSync(to) || !lstatSync(from).isDirectory()) return false;
  const CLONEFILEAT = 462;
  const HERE = -2;
  try {
    execFileSync("/usr/bin/perl", ["-e", `exit(syscall(${CLONEFILEAT}, ${HERE}, $ARGV[0], ${HERE}, $ARGV[1], 0) == 0 ? 0 : 1)`, from, to], { stdio: "ignore" });
    return existsSync(to);
  } catch {
    return false;
  }
}

/** The repo as it is on disk, to change or run without touching the real one. */
export function copyRepo(repo: string, copy: string) {
  cpSync(repo, copy, {
    recursive: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE, // instant where the disk can share blocks
    filter: (from) => {
      const rel = from.slice(repo.length + 1);
      if (rel === ".codeistory") return false;
      // a build's cache remembers where things were: in a copy it points at nothing
      if (/(^|[\\/])(\.next[\\/]cache|node_modules[\\/]\.cache)$/.test(rel)) return false;
      const st = lstatSync(from);
      if (rel && basename(rel) === "node_modules" && st.isDirectory() && cloneFolder(from, join(copy, rel))) {
        rmSync(join(copy, rel, ".cache"), { recursive: true, force: true });
        return false;
      }
      // a worktree's .git is a file that points back at the real repo: git commands in the copy would change it
      if (rel.split(sep).at(-1) === ".git" && !st.isDirectory()) return false;
      return st.isFile() || st.isDirectory() || st.isSymbolicLink(); // not sockets or pipes
    },
  });
  relink(join(repo, "node_modules"), join(copy, "node_modules"));
}
/** node_modules can be a link, as in a worktree; a relative one would point nowhere from the copy. */
export function relink(from: string, to: string) {
  if (!lstatSync(from, { throwIfNoEntry: false })?.isSymbolicLink() || !existsSync(from)) return;
  if (lstatSync(to, { throwIfNoEntry: false })) unlinkSync(to); // rmSync passes over a link that points nowhere
  symlinkSync(realpathSync(from), to);
}

/** The end of what a command said, without stack lines: they push out the line that says what's wrong. */
export const tail = (s: string) => s.replace(/^\s+at .*(\n|$)/gm, "").trimEnd().split("\n").slice(-12).map((l) => `  ${l}`).join("\n");

export async function noticed(repo: string, db: DB, target: string, opts: { test: string; limit?: number; patience?: number; say?: (s: string) => void }): Promise<NoticedReport> {
  const at = Date.now();
  const say = opts.say ?? (() => {});
  const fns = findFunctions(db, target) as { id: string; path: string; start: number; end: number }[];
  if (!fns.length) throw new UserError(`no function or file matches '${target}'`);
  const paths = [...new Set(fns.map((f) => f.path))];
  if (paths.length > 1) throw new UserError(`'${target}' is in ${paths.length} files; name one:\n${fns.slice(0, 12).map((f) => `  ${f.id}`).join("\n")}`);
  const path = paths[0];
  if (/\.html?$/i.test(path)) throw new UserError("scripts inside HTML can't be checked yet");
  const source = readFileSync(join(repo, path), "utf8");
  const row = db.prepare("SELECT value FROM meta WHERE key = 'indexed_at'").get() as { value: string } | undefined;
  if (row && lstatSync(join(repo, path)).mtimeMs / 1000 > Number(row.value) + 1) throw new UserError(`${path} changed since it was indexed. Run \`cis index\` first.`);
  const { found, skipped } = decisions(path, source, fns);
  const limit = opts.limit ?? 20;
  const todo = found.slice(0, limit);
  const report: NoticedReport = { test: opts.test, results: [], left: found.length - todo.length, skipped, reliable: true, seconds: 0 };
  if (!todo.length) return report;

  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cis-noticed-")));
  const interrupted = () => {
    rmSync(dir, { recursive: true, force: true });
    process.exit(130);
  };
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  try {
    const copy = join(dir, basename(repo));
    say("Copying the repo…");
    copyRepo(repo, copy);
    const file = join(copy, path);
    if (!realpathSync(file).startsWith(copy + sep)) throw new UserError(`${path} is a link to outside the repo, so it can't be changed in a copy`);
    let clock = Date.now() / 1000;
    const write = (text: string) => {
      writeFileSync(file, text);
      clock = Math.max(clock + 2, Date.now() / 1000); // build tools compare times, some to the second
      utimesSync(file, clock, clock);
    };

    say("Running the tests as they are…");
    const first = await run(opts.test, copy, 30 * 60_000);
    if (!first.ok) throw new UserError(`the tests don't pass in a copy of the repo before anything is changed, so there's nothing to compare with:\n${tail(first.output)}`);
    const timeout = Math.max(opts.patience ?? 20_000, first.ms * 4);
    say(`They pass, in ${(first.ms / 1000).toFixed(1)}s. Trying ${todo.length} decision${todo.length === 1 ? "" : "s"}, one run each…`);
    write(`)(} codeistory broke this copy on purpose\n${source}`);
    const broken = await run(opts.test, copy, timeout);
    write(source);
    if (broken.ok) throw new UserError(`the tests pass even with ${path} broken, so they don't use this copy of it. They may not load the file at all, or they run an installed package, a container or a path outside the repo.`);

    for (const [i, d] of todo.entries()) {
      write(flipped(source, d));
      const r = await run(opts.test, copy, timeout);
      const outcome: Outcome = r.hung ? "hung" : r.ok ? "not noticed" : didNotBuild(r.output, path) ? "couldn't check" : "noticed";
      report.results.push({ ...d, outcome });
      say(`  ${i + 1}/${todo.length}  ${path}:${d.line}  ${outcome}`);
    }
    write(source);
    report.reliable = (await run(opts.test, copy, timeout)).ok;
  } finally {
    process.removeListener("SIGINT", interrupted);
    process.removeListener("SIGTERM", interrupted);
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  if (report.reliable) save(db, source, fns, report.results);
  report.seconds = Math.round((Date.now() - at) / 1000);
  return report;
}

const hashOf = (source: string, start: number, end: number) => createHash("sha1").update(source.split(/\r?\n/).slice(start - 1, end).join("\n")).digest("hex").slice(0, 16);

/** Kept by the function's text, so a result goes away once the function changes. */
function save(db: DB, source: string, fns: { id: string; start: number; end: number }[], results: Checked[]) {
  const put = db.prepare("INSERT OR REPLACE INTO noticed VALUES (?, ?, ?, ?, ?, ?)");
  for (const r of results) {
    const fn = fns.find((f) => f.id === r.fid)!;
    put.run(r.fid, hashOf(source, fn.start, fn.end), r.line - fn.start, r.text, r.outcome, Math.floor(Date.now() / 1000));
  }
}

/** Lines of a file where a decision can go the other way and every test still passes, with its condition. */
export function unnoticedLines(repo: string, db: DB, path: string): Map<number, string> {
  const out = new Map<number, string>();
  const rows = db.prepare("SELECT f.start, f.end, n.hash, n.line, n.cond FROM noticed n JOIN functions f ON f.id = n.fid WHERE f.path = ? AND n.outcome = 'not noticed'").all(path) as { start: number; end: number; hash: string; line: number; cond: string }[];
  if (!rows.length) return out;
  let source: string;
  try {
    source = readFileSync(join(repo, path), "utf8");
  } catch {
    return out;
  }
  for (const r of rows) if (hashOf(source, r.start, r.end) === r.hash) out.set(r.start + r.line, r.cond);
  return out;
}

export function renderNoticed(r: NoticedReport): string {
  const out: string[] = [];
  const cut = (s: string) => (s.length > 90 ? `${s.slice(0, 89)}…` : s);
  const list = (title: string, rs: Checked[]) => {
    if (rs.length) out.push(title, ...rs.map((d) => `  ${d.path}:${d.line}  ${cut(d.text)}`), "");
  };
  const of = (o: Outcome) => r.results.filter((d) => d.outcome === o);
  if (!r.results.length) return r.skipped ? `Nothing to try: ${r.skipped} condition${r.skipped === 1 ? " has" : "s have"} no simple opposite.` : "No decisions here to try.";
  if (!r.reliable) out.push("Don't rely on this: the tests failed at the end with nothing changed, so they pass or fail by chance. Nothing was saved.", "");
  list("✗ No test notices when these go the other way:", of("not noticed"));
  list("? Couldn't check (the changed code didn't build):", of("couldn't check"));
  const caught = of("noticed").length;
  const hung = of("hung").length;
  out.push(`${caught + hung} of ${r.results.length} noticed${hung ? ` (${hung} by never finishing)` : ""}, in ${r.seconds}s.`);
  out.push(`Judged only by: ${r.test}`);
  if (r.left) out.push(`${r.left} more not tried (--limit ${r.results.length + r.left} for all).`);
  if (r.skipped) out.push(`${r.skipped} condition${r.skipped === 1 ? "" : "s"} skipped: no simple opposite.`);
  return out.join("\n");
}
