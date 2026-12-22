/** Swift calls into a shared Kotlin Multiplatform module are linked, only through a declared framework type. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { before, test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { initParsers } = await import("../src/parse.ts");
const { connect } = await import("../src/store.ts");
const { e2eFlow, renderE2E } = await import("../src/e2e.ts");

before(() => initParsers());

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

test("a Swift wrapper's calls through a framework type reach the shared Kotlin, and only those", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-kmp-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "shared/build.gradle.kts", 'kotlin { iosArm64 { binaries.framework { baseName = "Shared" } } }\n');
  write(r, "shared/src/commonMain/kotlin/a/Scores.kt", `package a
class Scores {
    fun add(name: String, points: Int) { totals[name] = (totals[name] ?: 0) + points }
    fun reset() { totals.clear() }
    private val totals = mutableMapOf<String, Int>()
}
class Other { fun reset() {} }
`);
  write(r, "App/ScoreBoard.swift", `import SwiftUI
import Shared

final class ScoreBoard {
    let scores = Shared.Scores()
    private var cache: [String: Int] = [:]

    func give(_ name: String) { scores.add(name: name, points: 1) }
    func clear() { scores.reset(); cache.removeAll() }
    func local() { reset() }
    func reset() {}
}
`);
  execFileSync("git", ["-C", r, "add", "-A"]);
  execFileSync("git", ["-C", r, "-c", "user.email=t@e", "-c", "user.name=t", "commit", "-qm", "init"]);
  await build(r);
  const db = connect(r);
  const callees = (id: string) => JSON.parse((db.prepare("SELECT callees FROM functions WHERE id = ?").get(id) as any).callees) as string[];
  assert.deepEqual(callees("App/ScoreBoard.swift::ScoreBoard.give"), ["shared/src/commonMain/kotlin/a/Scores.kt::Scores.add"]);
  // scores.reset() is Kotlin's Scores.reset (not Other.reset, not the Swift reset); a bare reset() stays in Swift
  assert.ok(callees("App/ScoreBoard.swift::ScoreBoard.clear").includes("shared/src/commonMain/kotlin/a/Scores.kt::Scores.reset"));
  assert.ok(!callees("App/ScoreBoard.swift::ScoreBoard.clear").some((c) => c.includes("Other.reset")));
  assert.deepEqual(callees("App/ScoreBoard.swift::ScoreBoard.local"), ["App/ScoreBoard.swift::ScoreBoard.reset"]);
  const f = await e2eFlow(r, db, { app: "", kind: "function", label: "give()", path: "App/ScoreBoard.swift", line: 8, targetId: "App/ScoreBoard.swift::ScoreBoard.give", span: null, module: false } as any, 2);
  assert.match(renderE2E(f!), /scores\.add\(\) · shared Kotlin/);
  db.close();
});
