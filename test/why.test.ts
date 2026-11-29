/** Why records (#11): one reason per change, from the most trusted source available. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const { whyOf, isGeneric } = await import("../src/why.ts");
const { record } = await import("../src/infer.ts");

test("ticket, agent task, decision record, PR, commit message, and an inferred reason only for a generic message", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-why-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", r, ...a], { stdio: "pipe" }).toString().trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "Tester");
  const write = (rel: string, text: string) => {
    mkdirSync(dirname(join(r, rel)), { recursive: true });
    writeFileSync(join(r, rel), text);
  };
  let n = 0;
  const change = (msg: string, extra?: () => void) => {
    write("src/a.ts", `export function a() {\n  return ${++n};\n}\n`);
    extra?.();
    git("add", "-A");
    git("commit", "-qm", msg);
    return git("rev-parse", "HEAD");
  };
  const first = change("add a");
  const ticketed = change("Return two (#12)");
  const agent = change("Speed up a()\n\nMake a() avoid the slow path when the cache is warm.\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>");
  const adr = change("Switch to integers", () => write("docs/adr/0002-integers.md", "# Use integers for money\n\nBecause floats round.\n"));
  const plain = change("Clamp a() to positive values\n\nNegative values broke the chart.");
  const generic = change("update");
  await build(r, { history: true });
  const db = connect(r);
  db.prepare("INSERT INTO tickets VALUES (?,?,?,?,?,?,?)").run("#12", "github-pr", "Return two", "Fixes #9", "u", "[]", "MERGED");
  db.prepare("INSERT INTO tickets VALUES (?,?,?,?,?,?,?)").run("#9", "github-issue", "a() should return two", "", "u", "[]", "CLOSED");
  db.prepare("INSERT INTO change_tickets VALUES (?,?,?)").run(ticketed, "#12", "pr");
  db.prepare("INSERT INTO change_tickets VALUES (?,?,?)").run(ticketed, "#9", "closes");

  assert.deepEqual(whyOf(r, db, ticketed), { sha: ticketed, source: "ticket", text: "a() should return two", ref: "#9", url: "u" });
  assert.equal(whyOf(r, db, agent).source, "agent");
  assert.equal(whyOf(r, db, agent).text, "Make a() avoid the slow path when the cache is warm.");
  assert.deepEqual([whyOf(r, db, adr).source, whyOf(r, db, adr).text], ["decision", "Use integers for money"]);
  assert.deepEqual([whyOf(r, db, plain).source, whyOf(r, db, plain).text], ["commit", "Clamp a() to positive values: Negative values broke the chart."]);
  assert.ok(isGeneric("update") && isGeneric("wip") && isGeneric("Merge commit from fork") && !isGeneric("Clamp a() to positive values"));
  assert.equal(whyOf(r, db, generic).text, "update", "nothing better yet");

  // A model's reason for the generic commit must cite a file that commit changed.
  const bad = record(db, r, { kind: "why", target: generic, text: "Bumps the constant.", citations: [{ path: "src/b.ts", start: 1, end: 1 }] });
  assert.equal(bad.ok, false);
  const good = record(db, r, { kind: "why", target: generic, text: "Moves a() to the next value.", citations: [{ path: "src/a.ts", start: 2, end: 2, quote: "return 6" }] });
  assert.equal(good.ok, true, JSON.stringify(good));
  assert.deepEqual([whyOf(r, db, generic).source, whyOf(r, db, generic).text], ["inferred", "Moves a() to the next value."]);
  assert.equal(whyOf(r, db, first).source, "commit");
  db.close();
});
