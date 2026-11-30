/** End-to-end: build a tiny git repo, index it, check what the index says. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { before, test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { moduleKey, resolveImports } = await import("../src/links.ts");
const { initParsers, parseFile } = await import("../src/parse.ts");
const { patternToRegex } = await import("../src/owners.ts");
const { readCobertura } = await import("../src/coverage.ts");
const { connect } = await import("../src/store.ts");
const views = await import("../src/views.ts");

const TS_SRC = `import { helper } from './util';

/** Adds two numbers. */
export function add(a: number, b: number): number {
  return helper(a) + b;
}

export const Banner = () => <Title text="hi" />;

function Title({ text }: { text: string }) {
  const inner = () => text.toUpperCase();
  return inner();
}

export class Cart {
  total(items: number[]) { return items.reduce((s, x) => s + x, 0); }
}
`;

const UTIL_SRC = `export function helper(x: number) {
  return x * 2;
}
`;

const TS_TEST = `import { add } from '../math';
it('adds', () => { expect(add(1, 2)).toBe(4); });
`;

const PY_SRC = `def public(x):
    """Doc."""
    return _private(x)


def _private(x):
    return x


class Store:
    def get(self, key):
        return key
`;

const PY_TEST = `from pkg.mod import public

def test_public():
    assert public(1) == 1
`;

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" }).toString();

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

function makeRepo(): string {
  const r = mkdtempSync(join(tmpdir(), "cis-"));
  git(r, "init", "-q", "-b", "main");
  git(r, "config", "user.email", "t@example.com");
  git(r, "config", "user.name", "Tester");
  write(r, "src/math.tsx", TS_SRC);
  write(r, "src/util.ts", UTIL_SRC);
  write(r, "src/__tests__/math.test.ts", TS_TEST);
  write(r, "pkg/mod.py", PY_SRC);
  write(r, "tests/test_mod.py", PY_TEST);
  write(r, ".github/CODEOWNERS", "* @everyone\n/src/ @frontend\n");
  git(r, "add", "-A");
  git(r, "commit", "-q", "-m", "initial");
  write(r, "src/util.ts", UTIL_SRC.replace("x * 2", "x * 3"));
  git(r, "commit", "-qam", "fix: helper doubled instead of tripled");
  write(r, "lcov.info", "SF:src/util.ts\nDA:1,1\nDA:2,0\nDA:3,0\nend_of_record\n");
  return r;
}

function fn(repo: string, id: string): any {
  const db = connect(repo);
  const row = db.prepare("SELECT * FROM functions WHERE id = ?").get(id);
  db.close();
  assert.ok(row, `missing ${id}`);
  return row;
}

const json = (s: string) => JSON.parse(s);

before(() => initParsers());

test("parses TypeScript shapes", () => {
  const ff = parseFile("src/math.tsx", TS_SRC)!;
  const by = Object.fromEntries(ff.functions.map((f) => [f.name, f]));
  assert.deepEqual(Object.keys(by).sort(), ["Banner", "Cart.total", "Title", "Title.inner", "add"]);
  assert.ok(by.add.hasDoc && by.add.exported);
  assert.equal(by.add.signature, "function add(a: number, b: number): number");
  assert.ok(by.Banner.kind === "component" && by.Banner.exported);
  assert.ok(!by.Title.exported);
  assert.ok(by["Title.inner"].nested);
  assert.ok(by["Cart.total"].kind === "method" && by["Cart.total"].exported);
  assert.ok(by.Banner.calls.includes("Title"), "JSX counts as a call");
  assert.ok(by.add.calls.includes("helper"));
  assert.deepEqual(ff.imports, ["./util"]);
});

test("parses Python shapes", () => {
  const ff = parseFile("pkg/mod.py", PY_SRC)!;
  const by = Object.fromEntries(ff.functions.map((f) => [f.name, f]));
  assert.deepEqual(Object.keys(by).sort(), ["Store.get", "_private", "public"]);
  assert.ok(by.public.hasDoc && by.public.exported);
  assert.ok(!by._private.exported);
  assert.equal(by["Store.get"].kind, "method");
});

test("aliased imports resolve to the original name", () => {
  const ts = parseFile("a.test.ts", "import { serveStatic as base } from '.';\nit('x', () => base({}));\n")!;
  assert.deepEqual(ts.fileCalls, ["it", "serveStatic"]);
  const py = parseFile("test_a.py", "from pkg.mod import parse as p\n\ndef test_x():\n    p(1)\n")!;
  assert.deepEqual(py.functions[0].calls, ["parse"]);
});

test("signature slicing survives non-ASCII text before the function", () => {
  const ff = parseFile("a.ts", 'const é = "ünïcode 🎉";\nexport function f(x: string) { return x; }\n')!;
  assert.equal(ff.functions[0].signature, "function f(x: string)");
});

test("links tests, history, owners and coverage", async () => {
  const repo = makeRepo();
  const stats = await build(repo);
  assert.equal(stats.functions, 9);
  assert.equal(stats.testFiles, 2);
  assert.deepEqual(stats.coverageReports, ["lcov.info"]);

  const add = fn(repo, "src/math.tsx::add");
  assert.deepEqual(json(add.tests), ["src/__tests__/math.test.ts"]);
  assert.deepEqual(json(add.gaps), []);
  assert.deepEqual(json(add.callees), ["src/util.ts::helper"]);

  const helper = fn(repo, "src/util.ts::helper");
  assert.equal(helper.callers, 1);
  assert.equal(helper.commits, 2);
  assert.equal(helper.fix_commits, 1);
  assert.deepEqual([helper.cov_lines, helper.cov_hit], [3, 1]);
  assert.deepEqual(json(helper.gaps).sort(), ["low-coverage", "no-doc", "no-tests"]);

  // #8: helper() has no test of its own, but add() calls it and add() is tested
  const db8 = connect(repo);
  assert.deepEqual(db8.prepare("SELECT via, steps FROM indirect_tests WHERE fid = 'src/util.ts::helper'").all().map((x: any) => ({ ...x })), [{ via: "src/math.tsx::add", steps: 1 }]);
  assert.match(views.renderFunction(views.functionDetail(db8, views.findFunctions(db8, "helper")[0])), /none of its own; reached from tested add\(\) \(indirect\)/);
  assert.deepEqual(json(fn(repo, "src/util.ts::helper").gaps).sort(), ["low-coverage", "no-doc", "no-tests"], "the gap stays: lanes and backtests don't change");
  db8.close();
  assert.deepEqual(json(fn(repo, "pkg/mod.py::public").tests), ["tests/test_mod.py"]);
  assert.deepEqual(json(fn(repo, "src/math.tsx::Title.inner").tests), []);
  assert.deepEqual(json(fn(repo, "src/math.tsx::Title").gaps), [], "internal component: not a public gap");

  const db = connect(repo);
  const owners = Object.fromEntries(
    (db.prepare("SELECT path, owners FROM files").all() as any[]).map((r) => [r.path, json(r.owners)]),
  );
  db.close();
  assert.deepEqual(owners["src/util.ts"], ["@frontend"]);
  assert.deepEqual(owners["pkg/mod.py"], ["@everyone"]);
});

test("re-run uses the cache and redoes only changed files", async () => {
  const repo = makeRepo();
  await build(repo);
  const again = await build(repo);
  assert.deepEqual([again.parsed, again.blamed], [0, 0]);

  write(repo, "pkg/mod.py", PY_SRC + "\n\ndef added():\n    return 1\n");
  const third = await build(repo);
  assert.deepEqual([third.parsed, third.blamed], [1, 1]);
  const added = fn(repo, "pkg/mod.py::added");
  assert.equal(added.uncommitted_lines, 2);
  assert.equal(added.commits, 0);
});

test("map ranks worst first and show finds functions", async () => {
  const repo = makeRepo();
  await build(repo);
  const db = connect(repo);
  const rows = views.fileRows(db);
  assert.equal(rows[0].path, "src/util.ts", "the file with a fix, gaps and low coverage");
  assert.ok(!rows.some((r) => r.path.includes("test")));
  assert.deepEqual(views.findFunctions(db, "helper").map((r) => r.id), ["src/util.ts::helper"]);
  assert.deepEqual(views.findFunctions(db, "src/math.tsx:add").map((r) => r.id), ["src/math.tsx::add"]);
  const detail = views.functionDetail(db, views.findFunctions(db, "helper")[0]);
  assert.deepEqual(detail.callers, ["src/math.tsx::add"]);
  assert.match(views.renderFunction(detail), /look like fixes/);
  db.close();
});

test("the index folder ignores itself", async () => {
  const repo = makeRepo();
  await build(repo);
  assert.equal(readFileSync(join(repo, ".codeistory", ".gitignore"), "utf8"), "*\n");
  assert.ok(!git(repo, "status", "--porcelain").includes(".codeistory"));
});

test("import resolution: relative, alias, Deno .ts suffix, python dotted", () => {
  const keys = new Set(["src/util", "lib/friends", "supabase/functions/_shared/time", "pkg/mod"]);
  assert.deepEqual([...resolveImports("src/math.tsx", ["./util"], keys)], ["src/util"]);
  assert.deepEqual([...resolveImports("app/x.tsx", ["@/lib/friends"], keys)], ["lib/friends"]);
  assert.deepEqual(
    [...resolveImports("supabase/functions/sync/a.ts", ["../_shared/time.ts"], keys)],
    ["supabase/functions/_shared/time"],
  );
  assert.deepEqual([...resolveImports("tests/test_mod.py", ["pkg.mod"], keys)], ["pkg/mod"]);
  assert.equal(moduleKey("lib/index.ts"), "lib");
});

test("CODEOWNERS patterns", () => {
  assert.ok(patternToRegex("*.ts").test("deep/dir/a.ts"));
  assert.ok(patternToRegex("/src/").test("src/a/b.ts"));
  assert.ok(!patternToRegex("/src/").test("lib/src/b.ts"));
  assert.ok(patternToRegex("docs/**/*.md").test("docs/a/b/c.md"));
});

test("Cobertura report with a source root", () => {
  const xml = `<coverage><sources><source>/abs/repo/src</source></sources><packages><package><classes>
    <class name="m" filename="codeistory/m.py"><lines><line number="1" hits="1"/><line number="2" hits="0"/></lines></class>
  </classes></package></packages></coverage>`;
  const cov = readCobertura(xml, "/abs/repo", new Set(["src/codeistory/m.py"]));
  assert.deepEqual([...cov.get("src/codeistory/m.py")!], [[1, 1], [2, 0]]);
});

test("barrels: imports through `export * from` resolve, but never to several modules at once", async () => {
  const { LinkIndex } = await import("../src/links.ts");
  const links = new LinkIndex();
  const set = (path: string, src: string) => links.set(path, parseFile(path, src)!);
  set("src/a.ts", "export function parse(x: string) { return x; }\n");
  set("src/locales/en.ts", "export function error(m: string) { return m; }\n");
  set("src/locales/fr.ts", "export function error(m: string) { return m; }\n");
  set("src/index.ts", "export * from './a';\nexport * from './locales/en';\nexport * from './locales/fr';\n");
  set("test/a.test.ts", "import { parse } from '../src';\nit('x', () => { parse('1'); console.error('boom'); });\n");
  links.flush();
  assert.deepEqual(links.testedBy("src/a.ts::parse"), ["test/a.test.ts"], "reached through the barrel");
  assert.deepEqual(links.testedBy("src/locales/en.ts::error"), [], "error() is in two reachable modules: unlinked");

  // A workspace package name resolves to its source entry.
  const ws = new LinkIndex(new Map([["@acme/core", "packages/core/src"]]));
  ws.set("packages/core/src/index.ts", parseFile("packages/core/src/index.ts", "export * from './run';\n")!);
  ws.set("packages/core/src/run.ts", parseFile("packages/core/src/run.ts", "export function run() { return 1; }\nexport function stop() { return 0; }\n")!);
  ws.set("packages/core/src/stop2.ts", parseFile("packages/core/src/stop2.ts", "export function stop() { return 2; }\n")!);
  ws.set("apps/web/main.test.ts", parseFile("apps/web/main.test.ts", "import { run, stop } from '@acme/core';\nit('x', () => { run(); stop(); });\n")!);
  ws.flush();
  assert.deepEqual(ws.testedBy("packages/core/src/run.ts::run"), ["apps/web/main.test.ts"]);
  assert.deepEqual(ws.testedBy("packages/core/src/run.ts::stop"), ["apps/web/main.test.ts"], "the imported stop(), not the other one");
  assert.deepEqual(ws.testedBy("packages/core/src/stop2.ts::stop"), []);
});

test("apps: workspaces, subpath exports mapped from dist to src, scope with dependencies", async () => {
  const { detectApps, scopeDirs, pnpmPatterns, appOf } = await import("../src/apps.ts");
  const r = mkdtempSync(join(tmpdir(), "cis-apps-"));
  write(r, "pnpm-workspace.yaml", "allowBuilds:\n  esbuild: false\npackages:\n  - 'packages/*'\n  - 'apps/*'\n");
  write(r, "package.json", JSON.stringify({ name: "root", private: true }));
  write(r, "packages/core/package.json", JSON.stringify({ name: "@acme/core", exports: { ".": { import: "./dist/index.mjs" }, "./http": { import: "./dist/http/index.mjs" } } }));
  write(r, "packages/ui/package.json", JSON.stringify({ name: "@acme/ui", main: "dist/index.js", dependencies: { "@acme/core": "workspace:*" } }));
  write(r, "apps/web/package.json", JSON.stringify({ name: "web", dependencies: { next: "15", "@acme/ui": "workspace:*" } }));
  const files = ["packages/core/src/index.ts", "packages/core/src/http/index.ts", "packages/ui/src/index.ts", "apps/web/app/page.tsx", "scripts/build.ts", "packages/core/package.json", "packages/ui/package.json", "apps/web/package.json", "package.json", "pnpm-workspace.yaml"];
  const keys = new Set(["packages/core/src", "packages/core/src/http", "packages/ui/src", "apps/web/app/page", "scripts/build"]);
  const ws = detectApps(r, files, keys);
  assert.deepEqual(pnpmPatterns("x: 1\npackages:\n  - 'a/*'\n  - b\nother:\n  - c\n"), ["a/*", "b"]);
  assert.deepEqual(ws.apps.map((a) => `${a.name}:${a.dir || "."}:${a.kind}`), ["web:apps/web:app", "@acme/core:packages/core:library", "@acme/ui:packages/ui:library", "root:.:app"]);
  assert.equal(ws.aliases.get("@acme/core"), "packages/core/src");
  assert.equal(ws.aliases.get("@acme/core/http"), "packages/core/src/http");
  assert.equal(ws.aliases.get("@acme/ui"), "packages/ui/src");
  assert.deepEqual(scopeDirs(ws.apps, "web")!.sort(), ["apps/web", "packages/core", "packages/ui"]);
  assert.equal(appOf(ws.apps, "scripts/build.ts")!.name, "root");
  assert.equal(appOf(ws.apps, "packages/core/src/http/index.ts")!.name, "@acme/core");
});

test("fix detection: bugs count, cosmetic fixes don't (#6)", async () => {
  const { isFix } = await import("../src/gitlog.ts");
  for (const s of ["fix: off by one in pagination", "fix(router): match trailing slash", "Fixes crash on empty input", "revert: bad cache key", "hotfix for login"]) assert.ok(isFix(s), s);
  for (const s of ["fix typo in README", "fix(docs): broken link", "Fix lint errors", "fix formatting", "chore(deps): bump", "fix some typos", "feat: add retries"]) assert.ok(!isFix(s), s);
});

test("resolve follows the file's own imports: static or lazy, and never into the repo for a Node built-in", async () => {
  await initParsers();
  const { LinkIndex } = await import("../src/links.ts");
  const links = new LinkIndex();
  const files: Record<string, string> = {
    "src/indexer.ts": "export async function build(repo) { return repo; }\n",
    "src/flow.ts": "function build(nodes) { return nodes; }\nexport function flowOf() { return build([]); }\n",
    "src/links.ts": "export class LinkIndex {\n  resolve(name) { return name; }\n}\n",
    "src/main.ts": [
      "import { resolve } from 'node:path';",
      "import { flowOf } from './flow.ts';",
      "export async function main(cmd) {",
      "  const { build } = await import('./indexer.ts');",
      "  flowOf();",
      "  return build(resolve(cmd));",
      "}",
      "",
    ].join("\n"),
  };
  for (const [p, src] of Object.entries(files)) links.set(p, parseFile(p, src)!);
  links.flush();
  assert.deepEqual(links.resolve("src/main.ts", "build").map((h: any) => h.id), ["src/indexer.ts::build"], "the lazy import names indexer's build, not flow's");
  assert.deepEqual(links.resolve("src/main.ts", "resolve"), [], "node:path's resolve isn't LinkIndex.resolve");
  assert.deepEqual(links.resolve("src/main.ts", "flowOf").map((h: any) => h.id), ["src/flow.ts::flowOf"]);
  assert.deepEqual(parseFile("src/main.ts", files["src/main.ts"])!.imports.sort(), ["./flow.ts", "./indexer.ts", "node:path"]);
});

test("entry points: a command switch gives one entry per command; MCP tools are entries", async () => {
  await initParsers();
  const ff = parseFile("src/main.ts", [
    "export async function main(cmd) {",
    "  switch (cmd) {",
    "    case 'index': { build(); return 0; }",
    "    case 'card':",
    "      card();",
    "      return 0;",
    "    case 'view': { view(); return 0; }",
    "  }",
    "}",
    "server.registerTool('status', { title: 'x' }, guard(async () => json(status())));",
    "",
  ].join("\n"))!;
  assert.deepEqual(ff.entries.map((e) => [e.kind, e.label, e.span, !!e.block]), [
    ["cli", "command index", [3, 3], true],
    ["cli", "command card", [4, 6], true],
    ["cli", "command view", [7, 7], true],
    ["tool", "tool status", [10, 10], false],
  ]);
  const { flowOfModule } = await import("../src/flow.ts");
  const src = "switch (cmd) {\n  case 'card':\n    card();\n    return 0;\n  case 'a': a(); break;\n  case 'b': b(); break;\n}\n";
  const f = flowOfModule("m.ts", src, "command card", 2, 4)!;
  assert.deepEqual(f.steps.map((s) => s.k), ["do", "return"], "a case's own statements, without its label");
});
