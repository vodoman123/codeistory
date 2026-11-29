/** The GitHub Action (#9): one card comment edited in place, careful-lane label and code-owner reviews. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { runAction, MARKER } = await import("../src/action.ts");

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}
const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" }).toString().trim();

/** A fake GitHub API that records calls and keeps comments. */
function fakeGitHub() {
  const calls: { method: string; path: string; body?: any }[] = [];
  const comments: { id: number; body: string }[] = [{ id: 1, body: "someone else's comment" }];
  const fetch = async (url: string, init: any = {}) => {
    const path = url.replace("https://api.github.com", "");
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });
    let status = 200;
    let out: any = {};
    if (method === "GET" && /\/issues\/\d+\/comments/.test(path)) out = comments;
    else if (method === "POST" && /\/issues\/\d+\/comments$/.test(path)) {
      const c = { id: comments.length + 1, body: body.body };
      comments.push(c);
      out = c;
    } else if (method === "PATCH" && /\/issues\/comments\/\d+$/.test(path)) {
      const c = comments.find((x) => x.id === Number(path.split("/").at(-1)))!;
      c.body = body.body;
      out = c;
    } else if (method === "DELETE") status = 404;
    return { ok: status < 400, status, json: async () => out, text: async () => JSON.stringify(out) };
  };
  return { fetch, calls, comments };
}

test("pull_request: one card comment, edited on the next push; careful lane labels and asks the code owners", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-action-"));
  git(r, "init", "-q", "-b", "main");
  git(r, "config", "user.email", "t@example.com");
  git(r, "config", "user.name", "Tester");
  write(r, ".github/CODEOWNERS", "/billing/ @acme/payments\n/auth/ @alice\n/search/ @bob\n");
  write(r, "billing/pay.ts", "export function pay(n) {\n  return n;\n}\n");
  git(r, "add", "-A");
  git(r, "commit", "-qm", "base");
  const base = git(r, "rev-parse", "HEAD");
  git(r, "checkout", "-qb", "feature");
  // a big change across three owner groups with untested public functions: careful
  write(r, "billing/pay.ts", "export function pay(n) {\n  return n * 2;\n}\n" + Array.from({ length: 400 }, (_, i) => `export function f${i}(x) {\n  return x + ${i};\n}\n`).join(""));
  write(r, "auth/login.ts", "export function login(u) {\n  return !!u;\n}\n");
  write(r, "search/find.ts", "export function find(q) {\n  return q;\n}\n");
  git(r, "add", "-A");
  git(r, "commit", "-qm", "big change");
  const head = git(r, "rev-parse", "HEAD");

  const event = join(r, "..", `event-${Date.now()}.json`);
  writeFileSync(event, JSON.stringify({ pull_request: { number: 7, base: { sha: base }, head: { sha: head }, user: { login: "alice" } } }));
  const summary = join(r, "..", `summary-${Date.now()}.md`);
  const out = join(r, "..", `out-${Date.now()}.txt`);
  writeFileSync(summary, "");
  writeFileSync(out, "");
  Object.assign(process.env, { INPUT_LANES: "0", GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: event, GITHUB_REPOSITORY: "acme/shop", GITHUB_TOKEN: "t", GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: out, GITHUB_API_URL: "https://api.github.com" });

  const gh = fakeGitHub();
  const first = await runAction(r, { fetch: gh.fetch as any, say: () => {} });
  assert.equal(first.lane, "careful");
  const mine = gh.comments.filter((c) => c.body.includes(MARKER));
  assert.equal(mine.length, 1, "one card comment");
  assert.match(mine[0].body, /### Careful lane · /);
  assert.match(mine[0].body, /\*\*Where to look\*\*/);
  assert.ok(gh.calls.some((c) => c.method === "POST" && c.path.endsWith("/issues/7/labels") && c.body.labels[0] === "lane:careful"));
  const review = gh.calls.find((c) => c.path.endsWith("/pulls/7/requested_reviewers"))!;
  assert.deepEqual(review.body, { reviewers: ["bob"], team_reviewers: ["payments"] }, "code owners of the changed files, not the author");
  const check = gh.calls.find((c) => c.path.endsWith("/check-runs"))!;
  assert.equal(check.body.name, "codeistory · careful lane");
  assert.equal(check.body.conclusion, "neutral", "a lane informs review; it never blocks a merge");
  assert.match(readFileSync(summary, "utf8"), /Careful lane/);
  assert.match(readFileSync(out, "utf8"), /^lane=careful$/m);

  // The next push edits the same comment instead of adding another.
  const second = await runAction(r, { fetch: gh.fetch as any, say: () => {} });
  assert.equal(second.lane, "careful");
  assert.equal(gh.comments.filter((c) => c.body.includes(MARKER)).length, 1);
  assert.ok(gh.calls.some((c) => c.method === "PATCH"));
  assert.equal(gh.comments.find((c) => c.id === 1)!.body, "someone else's comment", "other comments are left alone");
});
