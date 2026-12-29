/**
 * Re-check on save (#68): the reviewer and QA a solo developer doesn't have. When a file changes, codeistory
 * updates the index, finds the requirements whose flows the change touches, runs only the tests that prove their
 * criteria, and says what broke or came back, seconds after the edit that caused it.
 *
 * Test runners are found (pytest: the nearest pyproject.toml / pytest.ini / setup.cfg with a .venv or pytest on
 * PATH; vitest: the nearest package.json with node_modules/.bin/vitest; Node's own runner: a test that imports node:test,
 * with the options the package's "test" script gives it), or named in codeistory.tests.json:
 *   { "suites": [ { "root": "backend",              test paths are relative to this folder
 *                   "match": "backend/tests/",      test files this suite runs (a path prefix; default: root)
 *                   "cwd": ".",                     where the command runs (default: root)
 *                   "run": "docker compose exec -T -w /app/backend backend pytest -q -p no:cacheprovider {files} -k {names} --junitxml=/tmp/junit.xml",
 *                   "before": "docker compose cp backend/app backend:/app/backend/",   optional: e.g. code baked into an image
 *                   "after": "docker compose cp backend:/tmp/junit.xml {junit}" } ] }
 * {files}, {names} and {junit} are filled in shell-quoted: the test files, the test names (joined for pytest -k
 * or as a pattern for vitest -t and node --test-name-pattern), and where the JUnit report must end up. For Xcode and Gradle: {xcresult} is where a result
 * bundle must end up (read instead of {junit}), {only-testing} is -only-testing:<target>/<Class>/<method> per test
 * (the target is the test file's folder), and {gradle-tests} is --tests '*.<Class>.<method>' per test.
 */

import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync, watch as fsWatch, writeFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { appData, type AppData, type State } from "./app.ts";
import { loadAgreed } from "./agreed.ts";
import { baseOf, runBaseTests } from "./basetests.ts";
import { build } from "./indexer.ts";
import { loadReqs, parseReq, readJunit, reqImpact, testRef, testsNaming, type TestResult } from "./reqs.ts";
import { connect, UserError, type DB } from "./store.ts";

export const TESTS_FILE = "codeistory.tests.json";
const RECHECK_FILE = join(".codeistory", "recheck.json");

/** What a project's tests get to see: in a GitHub Action, not the token this runs with. */
export function testEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const ours = (k: string) => k === "NODE_TEST_CONTEXT" || (!!env.GITHUB_ACTIONS && /^(INPUT_|ACTIONS_|GITHUB_TOKEN$|GH_TOKEN$)/.test(k));
  return Object.fromEntries(Object.entries(env).filter(([k]) => !ours(k)));
}

export interface Suite {
  kind: "pytest" | "vitest" | "node" | "custom";
  root: string;
  match: string;
  cwd: string;
  run: string;
  before?: string;
  after?: string;
  files?: Set<string>; // just these, when another runner has tests in the same folder
}
export interface Recheck {
  at: string;
  files: string[]; // what was saved
  ran: number; // tests run
  seconds: number;
  changes: { req: string; criterion: string; from: State; to: State; text: string }[];
  note: string | null; // what couldn't be done
}

/** The package's own way of running node --test: its variables, program and options, without its reporters and files. */
export function nodeTest(script: string | undefined, bin: string): string {
  for (const part of (script ?? "").split(/&&|;|\|\|/)) {
    const words = part.trim().match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g) ?? [];
    const vars = words.slice(0, words.findIndex((w) => !/^\w+=/.test(w)));
    const [program, ...rest] = words.slice(vars.length);
    if ((program !== "node" && program !== "tsx") || !rest.includes("--test")) continue;
    const flags: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      if (!rest[i].startsWith("-")) continue; // a file
      const flag = [rest[i]];
      // these take what follows them
      if (/^(--import|--loader|--experimental-loader|--require|-r|--env-file|--conditions|-C|--tsconfig|--test-(reporter|reporter-destination|name-pattern|skip-pattern|concurrency|timeout))$/.test(rest[i]) && i + 1 < rest.length) flag.push(rest[++i]);
      if (!/^--(test$|test-(reporter|name-pattern|skip-pattern|only)|watch|experimental-test-coverage)/.test(flag[0])) flags.push(...flag);
    }
    return [...vars, program === "tsx" ? q(join(bin, "tsx")) : "node", ...flags, "--test"].join(" ");
  }
  return "node --test";
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The suites that can run this repo's tests: from codeistory.tests.json, else found. */
export function suites(repo: string, testFiles: string[]): Suite[] {
  const cfgPath = join(repo, TESTS_FILE);
  if (existsSync(cfgPath)) {
    let cfg: any;
    try {
      cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
    } catch (e) {
      throw new UserError(`${TESTS_FILE} isn't valid JSON: ${(e as Error).message}`);
    }
    return (cfg.suites ?? []).map((s: any) => ({ kind: "custom", root: s.root ?? ".", match: s.match ?? (s.root && s.root !== "." ? s.root.replace(/\/?$/, "/") : ""), cwd: s.cwd ?? s.root ?? ".", run: String(s.run ?? ""), before: s.before, after: s.after }));
  }
  const found = new Map<string, Suite>();
  const up = (file: string, names: string[]) => {
    let d = dirname(file);
    for (;;) {
      if (names.some((n) => existsSync(join(repo, d, n)))) return d;
      if (d === "." || d === "/" || d === "") return null;
      d = dirname(d);
    }
  };
  const onPath = (cmd: string) => (process.env.PATH ?? "").split(":").some((p) => p && existsSync(join(p, cmd)));
  for (const f of testFiles) {
    if (f.endsWith(".py")) {
      const root = up(f, ["pyproject.toml", "pytest.ini", "setup.cfg", "tox.ini"]);
      if (root === null || found.has(`py:${root}`)) continue;
      const venv = [".venv/bin/pytest", "venv/bin/pytest"].map((v) => join(root, v)).find((v) => existsSync(join(repo, v)));
      const bin = venv ? join(repo, venv) : onPath("pytest") ? "pytest" : null;
      if (!bin) continue;
      found.set(`py:${root}`, { kind: "pytest", root, match: root === "." ? "" : `${root}/`, cwd: root, run: `${q(bin)} -q -p no:cacheprovider {files} -k {names} --junitxml={junit}` });
    } else if (/\.[cm]?[jt]sx?$/.test(f) && usesNode(join(repo, f))) {
      const root = up(f, ["package.json"]) ?? ".";
      const had = found.get(`node:${root}`);
      if (had) {
        had.files!.add(f);
        continue;
      }
      let script: string | undefined;
      try {
        script = JSON.parse(readFileSync(join(repo, root, "package.json"), "utf8")).scripts?.test;
      } catch {}
      found.set(`node:${root}`, { kind: "node", root, match: root === "." ? "" : `${root}/`, cwd: root, files: new Set([f]), run: `${nodeTest(script, join(repo, root, "node_modules/.bin"))} --test-name-pattern={names} --test-reporter=junit --test-reporter-destination={junit} {files}` });
    } else if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(f)) {
      const root = up(f, ["package.json"]);
      if (root === null || found.has(`js:${root}`)) continue;
      const bin = join(repo, root, "node_modules/.bin/vitest");
      if (!existsSync(bin)) continue;
      found.set(`js:${root}`, { kind: "vitest", root, match: root === "." ? "" : `${root}/`, cwd: root, run: `${q(bin)} run {files} -t {names} --reporter=junit --outputFile={junit}` });
    }
  }
  return [...found.values()];
}

function usesNode(file: string): boolean {
  try {
    return /(?:from\s*|require\(\s*|import\s*\(?\s*)["']node:test["']/.test(readFileSync(file, "utf8"));
  } catch {
    return false;
  }
}

function sh(cmd: string, cwd: string): Promise<{ code: number; out: string }> {
  return new Promise((ok) => {
    execFile("sh", ["-c", cmd], { cwd, maxBuffer: 1 << 26, timeout: 600_000, env: testEnv() }, (err, stdout, stderr) => ok({ code: err ? ((err as any).code ?? 1) : 0, out: `${stdout}${stderr}` }));
  });
}

const lastSaid = (out: string) => out.trim().split("\n").map((l) => l.trim()).filter((l) => l && !/^at /.test(l)).slice(-3).join(" ").slice(0, 300);

/** Run these tests (file + name), suite by suite, and read their results. */
export async function runTests(repo: string, db: DB, tests: { file: string; name: string }[]): Promise<{ ran: number; note: string | null; results: TestResult[] }> {
  if (!tests.length) return { ran: 0, note: null, results: [] };
  const all = suites(repo, [...new Set(tests.map((t) => t.file))]);
  if (!all.length) return { ran: 0, results: [], note: `no test runner found for ${[...new Set(tests.map((t) => t.file))].slice(0, 2).join(", ")}: name one in ${TESTS_FILE}` };
  const results: TestResult[] = [];
  const notes: string[] = [];
  mkdirSync(join(repo, ".codeistory"), { recursive: true });
  for (const [i, s] of all.entries()) {
    const mine = tests.filter((t) => t.file.startsWith(s.match) && (s.files ? s.files.has(t.file) : !all.some((x) => x.files?.has(t.file))));
    if (!mine.length) continue;
    const junit = join(repo, ".codeistory", `recheck-${i}.xml`);
    const files = [...new Set(mine.map((t) => relative(join(repo, s.root), join(repo, t.file))))];
    const names = [...new Set(mine.map((t) => t.name))];
    const joined = s.kind === "vitest" || /--test-name-pattern|\b(vitest|jest)\b/.test(s.run) ? names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") : names.join(" or ");
    // Xcode writes a result bundle, not JUnit XML; xcodebuild refuses to overwrite one
    const xcresult = join(repo, ".codeistory", `recheck-${i}.xcresult`);
    rmSync(xcresult, { recursive: true, force: true });
    // -only-testing:<target>/<Class>/<method> (the target is the test file's folder) · --tests '*.Class.method'
    const onlyTesting = mine.map((t) => { const [cls, m] = splitTest(t.name); return `-only-testing:${q(`${basename(dirname(t.file))}/${cls}${m ? `/${m}` : ""}`)}`; }).join(" ");
    const gradleTests = mine.map((t) => `--tests ${q(`*${t.name.replace(/`/g, "")}`)}`).join(" ");
    const fill = (c: string) => c.replace(/\{files\}/g, files.map(q).join(" ")).replace(/\{names\}/g, q(joined)).replace(/\{junit\}/g, q(junit)).replace(/\{xcresult\}/g, q(xcresult)).replace(/\{only-testing\}/g, onlyTesting).replace(/\{gradle-tests\}/g, gradleTests);
    const cwd = join(repo, s.cwd);
    rmSync(junit, { force: true }); // an old report would be read as this run's
    const first = s.before ? await sh(fill(s.before), cwd) : null;
    if (first?.code) {
      // tests run on what an earlier build left would say nothing about this code
      notes.push(`"before" in ${TESTS_FILE} failed (exit ${first.code}), so no test was run: ${lastSaid(first.out)}`);
      if (s.after) await sh(fill(s.after), cwd);
      continue;
    }
    const r = await sh(fill(s.run), cwd);
    if (s.after) await sh(fill(s.after), cwd);
    const report = existsSync(junit) ? junit : existsSync(xcresult) ? xcresult : null;
    if (!report) {
      notes.push(`${s.kind} in ${s.root} wrote no report (exit ${r.code}): ${lastSaid(r.out)}`);
      continue;
    }
    results.push(...readJunit(repo, [report], db));
  }
  return { ran: results.length, note: notes.join("; ") || null, results };
}

/** "ShopTests.testBuy" → ["ShopTests", "testBuy"]; a bare name is its own class part. */
function splitTest(name: string): [string, string | null] {
  const i = name.lastIndexOf(".");
  return i > 0 ? [name.slice(0, i), name.slice(i + 1)] : [name, null];
}

/** The tests that prove the criteria of these requirements: named by id, or listed in a criterion's tests:. */
export function testsFor(repo: string, db: DB, reqIds: string[]): { file: string; name: string }[] {
  const want = new Set(reqIds);
  const out = new Map<string, { file: string; name: string }>();
  for (const t of testsNaming(repo, db)) if (t.keys.some((k) => want.has(k.split("/")[0]))) out.set(`${t.file}::${t.name}`, { file: t.file, name: t.name });
  for (const r of loadReqs(repo).filter((x) => want.has(x.id))) {
    for (const c of r.criteria) {
      for (const ref of c.tests) {
        const t = testRef(repo, ref);
        if (t) out.set(`${t.file}::${t.name}`, { file: t.file, name: t.name });
      }
    }
  }
  return [...out.values()];
}

/** One re-check: after these files changed, re-prove the requirements they touch. */
export async function recheck(repo: string, files: string[]): Promise<Recheck> {
  const t0 = Date.now();
  // where things stood before this edit: the index still has the code as it was
  let before: AppData | null = null;
  let known = new Set<string>();
  try {
    const db0 = connect(repo);
    before = await appData(repo, db0);
    known = new Set((db0.prepare("SELECT path FROM files").all() as { path: string }[]).map((r) => r.path));
    db0.close();
  } catch {}
  // editors' temporary files: gone by now, and never indexed
  files = files.filter((f) => existsSync(join(repo, f)) || known.has(f));
  await build(repo, {});
  const db = connect(repo);
  try {
    const reqFiles = files.filter((f) => f.startsWith("reqs/"));
    const ids = files.length ? (db.prepare(`SELECT id FROM functions WHERE path IN (${files.map(() => "?").join(",")})`).all(...files) as { id: string }[]).map((r) => r.id) : [];
    const touched = reqImpact(repo, db, ids, reqFiles)?.touched.map((t) => t.id) ?? [];
    // tests that changed run too, when they prove a criterion
    const named = testsNaming(repo, db).filter((t) => files.includes(t.file)).map((t) => t.keys[0].split("/")[0]);
    // and requirements that use what was saved further down: their results are out of date now
    const mid = await appData(repo, db);
    const lost = mid.reqs.filter((r) => r.criteria.some((c) => c.state !== "done" && before?.reqs.find((x) => x.id === r.id)?.criteria.find((x) => x.id === c.id)?.state === "done")).map((r) => r.id);
    const reqIds = [...new Set([...touched, ...named, ...lost])];
    const tests = testsFor(repo, db, reqIds).filter((t) => existsSync(join(repo, t.file)));
    const { ran, note } = await runTests(repo, db, tests);
    // a test edited while its criterion wasn't: the main branch's version has to pass as well
    const base = await runBaseTests(repo, db, baseOf(repo), loadReqs(repo).filter((r) => reqIds.includes(r.id)), loadAgreed(repo));
    const after = await appData(repo, db);
    const changes = before ? diff(before, after) : [];
    const r: Recheck = { at: new Date().toISOString(), files, ran, seconds: Math.round((Date.now() - t0) / 100) / 10, changes, note: note ?? base.note ?? (reqIds.length && !tests.length ? `no test names ${reqIds.join(", ")}'s criteria yet` : null) };
    mkdirSync(join(repo, ".codeistory"), { recursive: true });
    writeFileSync(join(repo, RECHECK_FILE), JSON.stringify(r, null, 1));
    return r;
  } finally {
    db.close();
  }
}

function diff(a: AppData, b: AppData): Recheck["changes"] {
  const out: Recheck["changes"] = [];
  for (const r of b.reqs) {
    const old = a.reqs.find((x) => x.id === r.id);
    for (const c of r.criteria) {
      const was = old?.criteria.find((x) => x.id === c.id)?.state;
      if (was && was !== c.state) out.push({ req: r.id, criterion: c.id, from: was, to: c.state, text: c.text });
    }
  }
  return out;
}

export function lastRecheck(repo: string): Recheck | null {
  try {
    return JSON.parse(readFileSync(join(repo, RECHECK_FILE), "utf8"));
  } catch {
    return null;
  }
}

export function renderRecheck(r: Recheck): string {
  const what = r.files.length === 1 ? r.files[0] : `${r.files.length} files`;
  const lines = [`${new Date(r.at).toLocaleTimeString()}  ${what} → ${r.ran} test${r.ran === 1 ? "" : "s"} in ${r.seconds}s`];
  for (const c of r.changes) {
    const mark = c.to === "broken" ? "✗ broke" : c.to === "done" ? "✓ proved" : c.from === "done" ? "· re-checking" : `· ${c.to}`;
    lines.push(`  ${mark.padEnd(13)} ${c.req} ${c.criterion}  ${c.text}`);
  }
  if (!r.changes.length && r.ran) lines.push("  every criterion it touches still holds");
  if (r.note) lines.push(`  ${r.note}`);
  return lines.join("\n");
}

/** Watch the repo; re-check after each burst of saves. Calls back with each result. */
export function watchRepo(repo: string, onResult: (r: Recheck) => void, opts: { debounceMs?: number } = {}): () => void {
  const skip = /(^|\/)(\.git|node_modules|\.codeistory|\.venv|venv|__pycache__|dist|build|\.next|coverage|htmlcov)(\/|$)/;
  let pending = new Set<string>();
  let timer: NodeJS.Timeout | null = null;
  let running = false;
  const flush = async () => {
    if (running) {
      timer = setTimeout(flush, 300);
      return;
    }
    const files = [...pending];
    pending = new Set();
    if (!files.length) return;
    running = true;
    try {
      onResult(await recheck(repo, files));
    } catch (e) {
      onResult({ at: new Date().toISOString(), files, ran: 0, seconds: 0, changes: [], note: (e as Error).message });
    } finally {
      running = false;
    }
  };
  // a person's answer or a note in a requirement's file proves nothing anew: only what tests are read against does
  const proven = (text: string, path: string) => {
    const { criteria, flows, status, title, outcome } = parseReq(text, path);
    return JSON.stringify([criteria, flows, status, title, outcome]);
  };
  const seen = new Map<string, string>();
  try {
    for (const r of loadReqs(repo)) seen.set(r.path, proven(readFileSync(join(repo, r.path), "utf8"), r.path));
  } catch {}
  const onlyNotes = (f: string) => {
    try {
      const now = proven(readFileSync(join(repo, f), "utf8"), f);
      const same = seen.get(f) === now;
      seen.set(f, now);
      return same;
    } catch {
      return false;
    }
  };
  const w = fsWatch(repo, { recursive: true }, (_ev, name) => {
    if (!name) return;
    const f = String(name).split("\\").join("/");
    if (f.startsWith("reqs/agreed/")) return; // an answer changes no code
    if (skip.test(f) || /\.(xml|log|tmp|swp)$|~$/.test(f)) return;
    if (/^reqs\/.*\.md$/.test(f) && !pending.has(f) && onlyNotes(f)) return;
    pending.add(f);
    if (timer) clearTimeout(timer);
    timer = setTimeout(flush, opts.debounceMs ?? 500);
  });
  return () => w.close();
}
