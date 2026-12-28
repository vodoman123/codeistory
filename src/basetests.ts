/**
 * The main branch's version of a test. When a branch edits or removes a test while the words it proves stay the same,
 * the edited test can't be the judge of its own edit: the old one has to pass on the new code as well. This finds
 * those tests, and runs the main branch's versions in a copy of the repo.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import * as gitlog from "./gitlog.ts";
import type { Agreed } from "./agreed.ts";
import { showFile, whileRefsStay } from "./gitlog.ts";
import { lastReviewed } from "./reviewed.ts";
import { copyRepo } from "./noticed.ts";
import { isTestPath } from "./parse.ts";
import { inputsOf, namedIn, reqAt, reqsEdited, resultsOf, testIn, testsNaming, type Inputs, type Req, type TestRef } from "./reqs.ts";
import type { DB } from "./store.ts";
import { bodyOf, essence } from "./testbody.ts";

const git = gitlog.tryGit;
export interface BaseRef {
  ref: string;
  sha: string;
  branch: string | null;
}
const mergeBases = new Map<string, string | null>(); // two commits' merge base never changes
/** Where this branch started from: the merge base with the default branch. On that branch itself, what its open answers are about (src/reviewed.ts), or HEAD. */
export const baseOf = (repo: string): BaseRef => whileRefsStay(repo, "base", () => findBase(repo));
function findBase(repo: string): BaseRef {
  const [head, name] = (git(repo, ["rev-parse", "HEAD", "--abbrev-ref", "HEAD"]) ?? "").split("\n");
  if (!head || !name) return { ref: "HEAD", sha: "HEAD", branch: null }; // no commits yet
  const refs = new Map((git(repo, ["for-each-ref", "--format=%(refname)%09%(objectname)%09%(symref)", "refs/heads", "refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master"]) ?? "").split("\n").map((l) => l.split("\t")).map(([ref, sha, to]) => [ref, { sha, to }]));
  const remote = refs.get("refs/remotes/origin/HEAD");
  const local = remote?.to?.replace("refs/remotes/origin/", "");
  // the local default branch first: it's where agreed requirements live, and it may be ahead of the remote
  const candidates: [string, string | undefined][] = [...[local, "main", "master"].map((b): [string, string | undefined] => [b ?? "", refs.get(`refs/heads/${b}`)?.sha]), [`origin/${local}`, remote?.sha], ...["origin/main", "origin/master"].map((b): [string, string | undefined] => [b, refs.get(`refs/remotes/${b}`)?.sha])];
  for (const [ref, sha] of candidates) {
    if (!sha) continue;
    const key = `${head} ${sha}`;
    if (!mergeBases.has(key)) mergeBases.set(key, git(repo, ["merge-base", head, sha]));
    const mb = mergeBases.get(key);
    if (mb && name === ref && mb === head) {
      const seen = lastReviewed(repo, head);
      if (seen && seen.sha !== head) return { ref: `${ref} as of ${seen.at} (${seen.sha.slice(0, 7)})`, sha: seen.sha, branch: name };
    }
    if (mb) return { ref, sha: mb, branch: name };
  }
  return { ref: "HEAD", sha: head, branch: name };
}

export interface ChangedTest {
  key: string; // R-002/A2
  file: string;
  line: number; // where it is on the base branch
  name: string;
  body: string; // a hash of the base branch's version
  how: "changed" | "gone" | "same"; // same: only something else in its file changed
  now: string; // a hash of what proves the criterion here
}
const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Tests in files this branch changed, for agreed criteria whose words it didn't. */
export function changedTests(repo: string, db: DB, base: BaseRef, reqs: Req[], agreed: Map<string, Agreed>): ChangedTest[] {
  const files = (git(repo, ["-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", "--diff-filter=MD", base.sha]) ?? "").split("\n").filter((f) => f && isTestPath(f));
  if (!files.length) return [];
  const then = new Map(files.map((f) => [f, showFile(repo, base.sha, f) ?? ""]));
  const read = (f: string) => {
    try {
      return readFileSync(join(repo, f), "utf8");
    } catch {
      return "";
    }
  };
  const thenNamed = files.flatMap((f) => namedIn(then.get(f)!, f));
  const nowNamed = testsNaming(repo, db);
  const edited = reqsEdited(repo, base);
  const out: ChangedTest[] = [];
  for (const r of reqs.filter((x) => x.status === "confirmed" || x.status === "changed")) {
    const old = edited?.has(r.path) ? reqAt(repo, base.sha, r.path) : r;
    if (!old || (old.status !== "confirmed" && old.status !== "changed")) continue;
    for (const c of r.criteria) {
      const was = old.criteria.find((x) => x.id === c.id);
      if (!was || squash(was.text) !== squash(c.text)) continue; // new words need a new test
      const key = `${r.id}/${c.id}`;
      const mine = (t: TestRef) => t.keys.includes(key) || t.keys.includes(r.id);
      const linked = (refs: string[], text: (f: string) => string | undefined) => refs.map((x) => x.split("::")).map(([f, n]) => (n && text(f) !== undefined ? testIn(text(f)!, f, n) : null)).filter((x): x is TestRef => !!x);
      const before = [...thenNamed.filter(mine), ...linked(was.tests, (f) => then.get(f))].filter((t, i, a) => a.findIndex((x) => x.file === t.file && x.name === t.name) === i);
      if (!before.length) continue;
      const here = [...nowNamed.filter(mine), ...linked(c.tests, read)].map((t) => ({ t, body: bodyAt(read(t.file), t) }));
      const now = hash(here.map((h) => h.body).sort().join("\n"));
      if (agreed.get(r.id)?.tests[c.id] === now) continue; // a person agreed to the tests as they are
      for (const t of before) {
        const body = bodyAt(then.get(t.file)!, t);
        const how = here.some((h) => h.body === body) ? "same" : here.some((h) => h.t.name === t.name) || here.length ? "changed" : "gone";
        out.push({ key, file: t.file, line: t.line, name: t.name, body: hash(body), how, now });
      }
    }
  }
  return out;
}

const bodyAt = (text: string, t: TestRef) => essence(bodyOf(text, t.line, t.file) ?? text.split("\n").slice(t.line - 1, t.line + 40).join("\n"));

/** A test, with what it calls in its own file: a setup shared by several tests is part of each. */
function withItsHelpers(text: string, t: TestRef): string {
  const lines = text.split("\n");
  const out = [bodyOf(text, t.line, t.file) ?? bodyAt(text, t)];
  const seen = new Set<string>();
  for (let i = 0; i < out.length; i++) {
    for (const [, name] of out[i].matchAll(/\b([A-Za-z_]\w*)\b/g)) {
      if (seen.has(name)) continue;
      seen.add(name);
      const at = lines.findIndex((l) => new RegExp(`^(?:export\\s+)?(?:(?:async\\s+)?(?:function\\*?|def)|const|let|var)\\s+${name}\\b`).test(l));
      if (at < 0) continue;
      const end = lines.findIndex((l, j) => j > at && /^[^\s})\]]/.test(l));
      out.push(lines.slice(at, end < 0 ? undefined : end).join("\n").trimEnd());
    }
  }
  return out.map(essence).join("\n");
}

const reworded = new Map<string, Map<string, string>>(); // a commit's history never changes
/** Each criterion ("R-002/A1") whose words the main line changed, and the commit just before it last did. A merged branch counts as one step. */
function rewordedIn(repo: string, sha: string): Map<string, string> {
  const k = `${repo}\t${sha}`;
  const had = reworded.get(k);
  if (had) return had;
  const out = new Map<string, string>();
  const log = git(repo, ["-c", "core.quotePath=false", "log", "--first-parent", "-m", "-p", "-U0", "--no-renames", "--no-color", "--no-ext-diff", "--format=%x00%H", sha, "--", "reqs"]) ?? "";
  for (const step of log.split("\0").slice(1)) {
    const at = step.slice(0, step.indexOf("\n") >>> 0);
    const was = new Map<string, string>();
    const now = new Map<string, string>();
    let id: string | null = null;
    for (const line of step.split("\n")) {
      if (line.startsWith("diff --git ")) id = /\/(R-\d+)[^/]*\.md$/.exec(line)?.[1] ?? null;
      const c = id && /^([-+])-\s+\*\*(A\d+)\*\*\s+(.*)$/.exec(line);
      if (c) (c[1] === "-" ? was : now).set(`${id}/${c[2]}`, squash(c[3]));
    }
    for (const [key, text] of now) if (was.has(key) && was.get(key) !== text && !out.has(key)) out.set(key, `${at}^`);
  }
  reworded.set(k, out);
  return out;
}

/**
 * Criteria whose words changed while every test that proves them stayed as it was: those tests were written for the
 * old words, so a pass says nothing about the new ones. A test that was edited, renamed or added since is taken to
 * be about the words as they are.
 */
export function testsOfOldWords(repo: string, db: DB, base: BaseRef, reqs: Req[]): Set<string> {
  const out = new Set<string>();
  if (!git(repo, ["rev-parse", "--verify", "-q", `${base.sha}^{commit}`])) return out;
  const edited = reqsEdited(repo, base);
  const before = rewordedIn(repo, base.sha);
  const named = testsNaming(repo, db);
  const then = new Map<string, { text: string; tests: TestRef[] }>();
  const at = (sha: string, f: string) => {
    const k = `${sha}\t${f}`;
    if (!then.has(k)) {
      const text = showFile(repo, sha, f) ?? "";
      then.set(k, { text, tests: namedIn(text, f) });
    }
    return then.get(k)!;
  };
  const texts = new Map<string, string>();
  const read = (f: string) => {
    if (!texts.has(f)) texts.set(f, existsSync(join(repo, f)) ? readFileSync(join(repo, f), "utf8") : "");
    return texts.get(f)!;
  };
  for (const r of reqs) {
    const old = edited?.has(r.path) ? reqAt(repo, base.sha, r.path) : r;
    for (const c of r.criteria) {
      const key = `${r.id}/${c.id}`;
      const was = old?.criteria.find((x) => x.id === c.id);
      const sha = !was ? null : squash(was.text) !== squash(c.text) ? base.sha : before.get(key);
      if (!sha) continue;
      const linked = c.tests.map((x) => x.split("::")).map(([f, n]) => (f && n ? testIn(read(f), f, n) : null)).filter((x): x is TestRef => !!x);
      const mine = [...named.filter((t) => t.keys.includes(key) || t.keys.includes(r.id)), ...linked];
      const untouched = (t: TestRef) => {
        const v = at(sha, t.file);
        const o = v.tests.find((x) => x.name === t.name) ?? testIn(v.text, t.file, t.name);
        return !!o && withItsHelpers(v.text, o) === withItsHelpers(read(t.file), t);
      };
      if (mine.length && mine.every(untouched)) out.add(key);
    }
  }
  return out;
}

interface BaseResults extends Inputs {
  base: string;
  results: { key: string; file: string; name: string; body: string; outcome: "pass" | "fail" | "couldn't run"; said?: string }[];
}
const FILE = join(".codeistory", "base-results.json");
export function loadBaseResults(repo: string, base: BaseRef): BaseResults | null {
  try {
    const j = JSON.parse(readFileSync(join(repo, FILE), "utf8")) as BaseResults;
    return j.base === base.sha ? j : null;
  } catch {
    return null;
  }
}

// the old test can't start on the new code: something it imports or calls was renamed. That isn't the app breaking.
const NOT_STARTED = /Cannot find (module|package|name)|ERR_MODULE_NOT_FOUND|SyntaxError|ImportError|ModuleNotFoundError|NameError|ReferenceError|has no exported member|does not provide an export|is not a function|is not a constructor|has no attribute|fixture '\w+' not found|unexpected keyword argument|positional argument/;

/** What a failed test said, in a line. */
const plain = (s: string) => s.replace(/&#10;|&#xa;/gi, "\n").replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const firstLine = (m?: string) => plain(/<failure\b[^>]*?\smessage="([^"]+)"/.exec(m ?? "")?.[1] ?? m ?? "").split("\n").map((l) => l.trim()).find((l) => l && !/^at /.test(l))?.replace(/^\[?\w*Error[^:]*:\s*/, "").slice(0, 160) || undefined;

/** Run the base branch's version of the tests this branch changed, on the code as it is here, in a copy. */
export async function runBaseTests(repo: string, db: DB, base: BaseRef, reqs: Req[], agreed: Map<string, Agreed>): Promise<{ ran: number; passed: number; failed: string[]; unstarted: string[]; note: string | null }> {
  const tests = changedTests(repo, db, base, reqs, agreed);
  if (!tests.length) return { ran: 0, passed: 0, failed: [], unstarted: [], note: null };
  const { runTests } = await import("./watch.ts");
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cis-base-tests-")));
  try {
    const copy = join(dir, basename(repo));
    const inputs = inputsOf(repo, db);
    copyRepo(repo, copy);
    // every test file the branch changed, helpers too: the old tests were written against the old ones
    for (const f of (git(repo, ["-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", "--diff-filter=MD", base.sha]) ?? "").split("\n").filter((x) => x && isTestPath(x))) {
      const text = showFile(repo, base.sha, f);
      if (text === null) continue;
      mkdirSync(dirname(join(copy, f)), { recursive: true });
      writeFileSync(join(copy, f), text);
    }
    const uniq = tests.filter((t, i) => tests.findIndex((x) => x.file === t.file && x.name === t.name) === i);
    const { ran, note, results } = await runTests(copy, db, uniq.map((t) => ({ file: t.file, name: t.name })));
    const out: BaseResults = { base: base.sha, ...inputs, results: [] };
    for (const t of tests) {
      const got = resultsOf(results, t).filter((r) => r.status !== "skip");
      if (!got.length) continue;
      const bad = got.filter((r) => r.status === "fail");
      out.results.push({ key: t.key, file: t.file, name: t.name, body: t.body, outcome: !bad.length ? "pass" : bad.every((r) => NOT_STARTED.test(r.message ?? "")) ? "couldn't run" : "fail", ...(bad.length ? { said: firstLine(bad[0].message) } : {}) });
    }
    mkdirSync(join(repo, ".codeistory"), { recursive: true });
    if (out.results.length || existsSync(join(repo, FILE))) writeFileSync(join(repo, FILE), JSON.stringify(out));
    const keys = (o: string) => [...new Set(out.results.filter((r) => r.outcome === o).map((r) => r.key))];
    return { ran, passed: new Set(out.results.filter((r) => r.outcome === "pass").map((r) => `${r.file}::${r.name}`)).size, unstarted: keys("couldn't run"), failed: out.results.filter((r) => r.outcome === "fail").map((r) => r.key), note: note ?? (out.results.length < tests.length ? `${tests.length - out.results.length} of ${base.ref}'s tests gave no result` : null) };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
