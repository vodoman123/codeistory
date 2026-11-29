/** Health on the flow (#33): untested branches, changed lines, lines last touched by a fix. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const { e2eFlow, renderE2E } = await import("../src/e2e.ts");
const { readBranches } = await import("../src/coverage.ts");

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" }).toString();
function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

const SRC = [
  "export function ship(order) {", //            1
  "  if (!order.paid) {", //                     2
  "    return 'unpaid';", //                     3
  "  } else {", //                               4
  "    log(order);", //                          5
  "  }", //                                      6
  "  const who = order.name ?? 'someone';", //   7
  "  return who;", //                            8
  "}", //                                        9
  "function log(o) { return o; }", //            10
  "",
].join("\n");

test("branch arms, sub-expression branches, changed lines and fix lines are marked", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-overlay-"));
  git(r, "init", "-q", "-b", "main");
  git(r, "config", "user.email", "t@example.com");
  git(r, "config", "user.name", "Tester");
  write(r, "src/ship.ts", SRC.replace("return who;", "return who + '';"));
  git(r, "add", "-A");
  git(r, "commit", "-qm", "add ship");
  write(r, "src/ship.ts", SRC);
  git(r, "commit", "-qam", "fix: ship returned the wrong type");
  git(r, "checkout", "-qb", "feature");
  write(r, "src/ship.ts", SRC.replace("    log(order);", "    log(order); // audit"));
  // LCOV: the `if` on line 2 took its else arm only; the ?? on line 7 never used its fallback; line 3 never ran.
  write(
    r,
    "coverage/lcov.info",
    ["SF:src/ship.ts", "DA:2,4", "DA:3,0", "DA:5,4", "DA:7,4", "DA:8,4", "BRDA:2,0,0,0", "BRDA:2,0,1,4", "BRDA:7,1,0,4", "BRDA:7,1,1,0", "end_of_record", ""].join("\n"),
  );

  await build(r);
  const db = connect(r);
  const fn = db.prepare("SELECT * FROM functions WHERE id = 'src/ship.ts::ship'").get() as any;
  const e = (await e2eFlow(r, db, { app: "", kind: "function", label: "ship()", path: fn.path, line: fn.start, targetId: fn.id, span: null, module: false }, 0))!;
  const text = renderE2E(e);
  db.close();

  assert.match(text, /if !order\.paid\s+✗ no test takes this\n.*return 'unpaid'\s+✗ not run by tests/, "then arm: never taken, and its line never ran");
  assert.match(text, /else\n.*log\(\)\s+● changed/, "line 5 changed on this branch");
  assert.match(text, /\(sets values\)\s+✗ 1 of 2 branch outcomes untested/, "the ?? fallback on line 7, on a line with no calls");
  assert.match(text, /return who\s+⚑ fix [0-9a-f]{7}/, "line 8 was last changed by the fix commit");
  assert.match(text, /2 untested branches, 1 untested line · 1 changed on this branch · 1 last touched by a fix/);
});

test("Cobertura branch counts", () => {
  const r = mkdtempSync(join(tmpdir(), "cis-cob-"));
  write(
    r,
    "coverage.xml",
    `<coverage><sources><source>${r}</source></sources><packages><package><classes><class filename="m.py"><lines>
      <line number="3" hits="2" branch="true" condition-coverage="50% (1/2)"/>
      <line number="4" hits="2"/>
    </lines></class></classes></package></packages></coverage>`,
  );
  const b = readBranches(join(r, "coverage.xml"), r, new Set(["m.py"]));
  assert.deepEqual(b.get("m.py")!.get(3), { arms: null, covered: 1, total: 2 });
});
