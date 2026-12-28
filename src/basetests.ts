/**
 * The main branch's version of a test. When a branch edits or removes a test while the words it proves stay the same,
 * the edited test can't be the judge of its own edit: the old one has to pass on the new code as well. This finds
 * those tests, and runs the main branch's versions in a copy of the repo.
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Agreed } from "./agreed.ts";
import { showFile, whileRefsStay } from "./gitlog.ts";
import { lastReviewed } from "./reviewed.ts";
import { copyRepo } from "./noticed.ts";
import { isTestPath } from "./parse.ts";
import { inputsOf, namedIn, reqAt, reqsEdited, resultsOf, testIn, testsNaming, type Inputs, type Req, type TestRef } from "./reqs.ts";
import type { DB } from "./store.ts";
import { bodyOf, essence } from "./testbody.ts";

function git(repo: string, args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}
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
  const bodyAt = (text: string, t: TestRef) => essence(bodyOf(text, t.line, t.file) ?? text.split("\n").slice(t.line - 1, t.line + 40).join("\n"));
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

interface BaseResults extends Inputs {
  base: string;
  results: { key: string; file: string; name: string; body: string; outcome: "pass" | "fail" | "couldn't run" }[];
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

/** Run the base branch's version of the tests this branch changed, on the code as it is here, in a copy. */
export async function runBaseTests(repo: string, db: DB, base: BaseRef, reqs: Req[], agreed: Map<string, Agreed>): Promise<{ ran: number; failed: string[]; note: string | null }> {
  const tests = changedTests(repo, db, base, reqs, agreed);
  if (!tests.length) return { ran: 0, failed: [], note: null };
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
      out.results.push({ key: t.key, file: t.file, name: t.name, body: t.body, outcome: !bad.length ? "pass" : bad.every((r) => NOT_STARTED.test(r.message ?? "")) ? "couldn't run" : "fail" });
    }
    mkdirSync(join(repo, ".codeistory"), { recursive: true });
    if (out.results.length || existsSync(join(repo, FILE))) writeFileSync(join(repo, FILE), JSON.stringify(out));
    return { ran, failed: out.results.filter((r) => r.outcome === "fail").map((r) => r.key), note: note ?? (out.results.length < tests.length ? `${tests.length - out.results.length} of ${base.ref}'s tests gave no result` : null) };
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
