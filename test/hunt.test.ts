/** Hunt targets (#40): a ranking from facts, with reasons, and nested handlers counted on their own. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const { huntTargets } = await import("../src/hunt.ts");

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" }).toString();
function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

test("past fixes, untaken branches and missing tests rank a function; its nested handler's branches don't", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-hunt-"));
  git(r, "init", "-q", "-b", "main");
  git(r, "config", "user.email", "t@example.com");
  git(r, "config", "user.name", "Tester");
  const screen = (v: string) =>
    ["export function Screen(p) {", "  const onSave = () => {", "    if (p.a) save();", "    else if (p.b) skip();", "  };", `  return p.x ? ${v} : null;`, "}", ""].join("\n");
  write(r, "src/screen.tsx", screen("1"));
  write(r, "src/calm.ts", "function calm(n) {\n  const x = n + 1;\n  return x;\n}\n");
  git(r, "add", "-A");
  git(r, "commit", "-qm", "add");
  write(r, "src/screen.tsx", screen("2"));
  git(r, "commit", "-qam", "fix: wrong value");
  // the handler's branches (lines 3-4) are untested; the screen's own ternary (line 6) half-tested
  write(r, "coverage/lcov.info", ["SF:src/screen.tsx", "BRDA:3,0,0,0", "BRDA:3,0,1,0", "BRDA:4,1,0,0", "BRDA:4,1,1,0", "BRDA:6,2,0,3", "BRDA:6,2,1,0", "end_of_record", ""].join("\n"));
  await build(r, { history: true });
  const db = connect(r);
  const t = huntTargets(db);
  db.close();
  const screenT = t.find((x) => x.name === "Screen")!;
  const handler = t.find((x) => x.name === "Screen.onSave")!;
  assert.deepEqual(screenT.reasons, ["1 past fix", "1 branch outcome no test takes", "public, no tests", "changed in the last 90 days"]);
  assert.deepEqual(handler.reasons, ["4 branch outcomes no test takes", "changed in the last 90 days"], "the handler's branches are its own");
  assert.ok(!t.some((x) => x.name === "calm"), "nothing points at calm()");
  assert.equal(t[0].name, "Screen");
});
