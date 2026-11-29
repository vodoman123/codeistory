/** Replay: per-function events across commits, renames, merges, and resuming. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const views = await import("../src/views.ts");

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" }).toString();

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

function commit(repo: string, msg: string) {
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", msg);
}

const G_BODY = "{\n  const total = items.reduce((s, x) => s + x, 0);\n  return total / items.length;\n}";

function makeRepo(): string {
  const r = mkdtempSync(join(tmpdir(), "cis-replay-"));
  git(r, "init", "-q", "-b", "main");
  git(r, "config", "user.email", "t@example.com");
  git(r, "config", "user.name", "Tester");
  // 1: two functions, one of them tested
  write(r, "src/a.ts", `export function f(x: number) {\n  return x + 1;\n}\n\nexport function g(items: number[]) ${G_BODY}\n`);
  write(r, "src/a.test.ts", `import { f } from './a';\nit('f', () => expect(f(1)).toBe(2));\n`);
  commit(r, "add a");
  // 2: a fix changes f's body
  write(r, "src/a.ts", `export function f(x: number) {\n  return x + 2;\n}\n\nexport function g(items: number[]) ${G_BODY}\n`);
  commit(r, "fix: f was off by one");
  return r;
}

function events(repo: string, fid: string) {
  const db = connect(repo);
  const ev = views.historyEvents(db, fid);
  db.close();
  return ev?.map((e) => e.changes.join("+")) ?? null;
}

function dump(repo: string): string {
  const db = connect(repo);
  const rows = db
    .prepare(
      `SELECT c.sha, e.fid, e.changes, e.renamed_from, e.tests, e.gaps, l.alive
       FROM fn_events e JOIN commits c USING (idx) JOIN lineages l USING (lid) ORDER BY c.idx, e.fid`,
    )
    .all();
  db.close();
  return JSON.stringify(rows);
}

test("records adds, body changes from fixes, renames and lost tests", async () => {
  const r = makeRepo();
  // 3: rename g → mean with the same body
  write(r, "src/a.ts", `export function f(x: number) {\n  return x + 2;\n}\n\nexport function mean(items: number[]) ${G_BODY}\n`);
  commit(r, "rename g to mean");
  // 4: the test file goes away
  rmSync(join(r, "src/a.test.ts"));
  commit(r, "drop tests");
  // 5: move the file
  git(r, "mv", "src/a.ts", "src/math.ts");
  commit(r, "move a.ts to math.ts");

  const stats = await build(r, { since: "all" });
  assert.equal(stats.history!.commits, 5);

  assert.deepEqual(events(r, "src/math.ts::f"), ["added", "body", "tests-lost", "renamed"]);
  assert.deepEqual(events(r, "src/math.ts::mean"), ["added", "renamed", "renamed"]);

  const db = connect(r);
  const ev = views.historyEvents(db, "src/math.ts::f")!;
  assert.ok(ev[1].fix, "the body change came from a fix commit");
  assert.deepEqual(ev[0].tests, ["src/a.test.ts"]);
  assert.deepEqual(ev[2].gaps, ["no-tests", "no-doc"]);
  assert.equal(ev[3].renamedFrom, "src/a.ts::f");
  const detail = views.functionDetail(db, views.findFunctions(db, "src/math.ts::f")[0]);
  assert.deepEqual(
    { changes: detail.history!.changes, fixes: detail.history!.fixes, renames: detail.history!.renames },
    { changes: 3, fixes: 1, renames: 1 },
  );
  db.close();
});

test("a merged PR is one step on the first-parent chain", async () => {
  const r = makeRepo();
  git(r, "checkout", "-q", "-b", "feature");
  write(r, "src/b.ts", "export function h() {\n  return 1;\n}\n");
  commit(r, "add h");
  write(r, "src/b.ts", "export function h() {\n  return 2;\n}\n");
  commit(r, "tweak h");
  git(r, "checkout", "-q", "main");
  git(r, "merge", "-q", "--no-ff", "feature", "-m", "Merge feature");

  const stats = await build(r, { since: "all" });
  assert.equal(stats.history!.commits, 3, "two commits on main plus the merge; the branch's commits are inside it");
  assert.deepEqual(events(r, "src/b.ts::h"), ["added"]);
  const db = connect(r);
  const merge = db.prepare("SELECT is_merge, subject FROM commits ORDER BY idx DESC LIMIT 1").get() as any;
  db.close();
  assert.deepEqual({ ...merge }, { is_merge: 1, subject: "Merge feature" });
});

test("resuming after new commits gives the same history as a full replay", async () => {
  const r = makeRepo();
  await build(r, { since: "all" });

  write(r, "src/a.ts", `/** Adds two. */\nexport function f(x: number) {\n  return x + 2;\n}\n\nexport function mean(items: number[]) ${G_BODY}\n`);
  commit(r, "document f, rename g");
  write(r, "src/c.test.ts", `import { mean } from './a';\nit('mean', () => expect(mean([2])).toBe(2));\n`);
  commit(r, "test mean");

  const resumed = await build(r);
  assert.ok(resumed.history!.resumed);
  assert.equal(resumed.history!.commits, 2);
  assert.equal(resumed.history!.parsed, 2, "only the two new file versions are parsed");
  const incremental = dump(r);

  rmSync(join(r, ".codeistory"), { recursive: true });
  await build(r, { since: "all" });
  assert.equal(dump(r), incremental);
  assert.deepEqual(events(r, "src/a.ts::f"), ["added", "body", "doc-added"]);
  assert.deepEqual(events(r, "src/a.ts::mean"), ["added", "renamed", "tests-added"]);

  const again = await build(r);
  assert.equal(again.history!.commits, 0, "nothing new: up to date");
});

test("a window starts from a baseline of what existed before it", async () => {
  const r = makeRepo();
  // Backdate the first commit so a "since" window excludes it.
  git(r, "rebase", "-q", "--root", "--exec",
    "test \"$(git log -1 --format=%s)\" = 'add a' && GIT_COMMITTER_DATE='2020-01-01T00:00:00' git commit -q --amend --no-edit --date='2020-01-01T00:00:00' || true");
  const stats = await build(r, { since: "2021-01-01" });
  assert.equal(stats.history!.commits, 1);
  assert.deepEqual(events(r, "src/a.ts::f"), ["baseline", "body"]);
});

test("a file with two functions sharing a bare name can change and be deleted", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-replay-"));
  git(r, "init", "-q", "-b", "main");
  git(r, "config", "user.email", "t@example.com");
  git(r, "config", "user.name", "Tester");
  const two = (n: number) =>
    `export class A {\n  get() { return ${n}; }\n}\nexport class B {\n  get() { return ${n + 1}; }\n}\n`;
  write(r, "src/ab.ts", two(1));
  commit(r, "add");
  write(r, "src/ab.ts", two(5));
  commit(r, "change");
  rmSync(join(r, "src/ab.ts"));
  commit(r, "delete");
  const stats = await build(r, { since: "all" });
  assert.equal(stats.history!.commits, 3);
  assert.deepEqual(events(r, "src/ab.ts::A.get"), ["added", "body", "removed"]);
  assert.deepEqual(events(r, "src/ab.ts::B.get"), ["added", "body", "removed"]);
});

test("index is current code only until the change map is asked for, then keeps it current", async () => {
  const r = makeRepo();
  const plain = await build(r);
  assert.equal(plain.history, null, "no replay by default");
  let db = connect(r);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM commits").get() as any).n, 0);
  assert.match(views.status(db).changeMap, /not built/);
  db.close();

  const full = await build(r, { history: true });
  assert.equal(full.history!.commits, 2, "--history replays every commit");
  assert.equal(full.history!.since, "all");

  write(r, "src/a.ts", "export function f(x: number) {\n  return x + 3;\n}\n");
  commit(r, "change f, drop g");
  const next = await build(r);
  assert.ok(next.history!.resumed, "a plain index keeps an existing change map current");
  assert.equal(next.history!.commits, 1);
  db = connect(r);
  assert.match(views.status(db).changeMap, /^3 commits on main \(all history/);
  db.close();
});
