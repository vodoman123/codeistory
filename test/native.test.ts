/** Swift and Kotlin: functions, calls, docs, tests, entry points and flows; and what `cis index` says it skipped. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { before, test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { initParsers, isTestPath, parseFile, skippedCode } = await import("../src/parse.ts");
const { flowOf, renderFlow } = await import("../src/flow.ts");
const { connect } = await import("../src/store.ts");

before(() => initParsers());

const SWIFT = `import SwiftUI

@main
struct PartyApp: App {
    var body: some Scene { WindowGroup { HomeView() } }
}

struct HomeView: View {
    var body: some View { Text(greeting()) }
    private func greeting() -> String { "hi" }
}

/// The room everyone joins.
/// Two lines of doc.
final class Room {
    private var members: [String] = []

    init(host: String) { members.append(host) }

    func join(_ name: String) throws -> Int {
        guard !name.isEmpty else { throw JoinError.blank }
        if members.contains(name) { return -1 } else if name.count > 20 { return -2 }
        switch name.first {
        case "A", "B": log("early")
        default: break
        }
        for m in members { if m == name { break } }
        do { try save(name) } catch let e as SaveError { report(e) }
        members.append(name)
        return members.count
    }

    var size: Int { members.count }
}

private extension Room {
    func save(_ name: String) throws { store(name) }
}
`;

const SWIFT_TEST = `import XCTest
@testable import App

final class RoomTests: XCTestCase {
    func testJoin() throws {
        let room = Room(host: "Alex")
        XCTAssertEqual(try room.join("Sam"), 2)
    }
}
`;

const KOTLIN = `package com.example.core

import com.example.util.Format
import kotlinx.serialization.json.Json as J

/** Scores a round. */
fun Room.score(x: Int): Int = x * 2

class Room(val host: String) {
    private val members = mutableListOf(host)
    init { check(host.isNotBlank()) }

    fun join(name: String): Int {
        if (name.isBlank()) return -1 else if (name in members) { return -2 }
        when (name.first()) {
            'A', 'B' -> log("early")
            else -> {}
        }
        try { save(name) } catch (e: Exception) { report(e) } finally { flush() }
        members.add(name)
        return members.size
    }

    private fun save(name: String) { store(name) }
}

@Composable
fun RoomScreen(room: Room) { Text(room.host) }

class MainActivity : ComponentActivity() {
    override fun onCreate(state: Bundle?) { super.onCreate(state); setContent { RoomScreen(Room("x")) } }
}

fun main() { Room("cli").join("a") }
`;

const KOTLIN_TEST = `package com.example

import com.example.core.Room
import org.junit.Test

class RoomTest {
    @Test fun \`joining twice is refused\`() {
        val room = Room("Alex")
        assertEquals(-2, room.join("Alex"))
    }
}
`;

test("Swift: functions, kinds, docs, visibility, calls and entries", () => {
  const ff = parseFile("App/Room.swift", SWIFT)!;
  const by = Object.fromEntries(ff.functions.map((f) => [f.name, f]));
  assert.deepEqual(Object.keys(by), ["PartyApp.body", "HomeView.body", "HomeView.greeting", "Room.init", "Room.join", "Room.size", "Room.save"]);
  assert.equal(by["HomeView.body"].kind, "component", "a SwiftUI view's body");
  assert.equal(by["HomeView.body"].short, "HomeView", "HomeView() links to it");
  assert.equal(by["PartyApp.body"].kind, "method", "an App isn't a View");
  assert.equal(by["Room.init"].short, "Room", "Room(host:) links to the initializer");
  assert.equal(by["HomeView.greeting"].exported, false, "private");
  assert.equal(by["Room.save"].exported, false, "inside a private extension");
  assert.equal(by["Room.join"].exported, true);
  assert.deepEqual(by["Room.join"].calls, ["contains", "log", "save", "report", "append"]);
  assert.deepEqual(by["HomeView.body"].calls, ["Text", "greeting"]);
  assert.equal(by["Room.init"].hasDoc, false, "the doc above the class is the class's, not its first member's");
  assert.deepEqual(ff.imports, ["SwiftUI"]);
  assert.deepEqual(ff.entries, [
    { kind: "screen", label: "app PartyApp", line: 3, target: "PartyApp.body" },
    { kind: "screen", label: "screen HomeView", line: 5, present: "HomeView" }, // shown in the window: resolved to its view by entries.ts
  ]);
});

test("Swift: doc comments of /// lines", () => {
  const ff = parseFile("a.swift", "struct A {\n    /// One.\n    /// Two.\n    func f() {}\n\n    // not a doc\n    func g() {}\n}\n")!;
  assert.deepEqual(ff.functions.map((f) => [f.name, f.hasDoc, f.docLines]), [["A.f", true, [2, 3]], ["A.g", false, undefined]]);
});

test("Kotlin: functions, extension receivers, constructors, composables, entries", () => {
  const ff = parseFile("core/src/main/kotlin/com/example/core/Room.kt", KOTLIN)!;
  const by = Object.fromEntries(ff.functions.map((f) => [f.name, f]));
  assert.deepEqual(Object.keys(by), ["Room.score", "Room.init", "Room.join", "Room.save", "RoomScreen", "MainActivity.onCreate", "main"]);
  assert.equal(by["Room.score"].kind, "function", "a top-level extension function");
  assert.equal(by["Room.score"].hasDoc, true);
  assert.equal(by["Room.init"].short, "Room");
  assert.equal(by["Room.save"].exported, false);
  assert.equal(by["RoomScreen"].kind, "component");
  assert.ok(by["Room.join"].calls.includes("save"));
  assert.deepEqual(ff.imports, ["com.example.util.Format", "kotlinx.serialization.json.Json"]);
  assert.deepEqual(ff.entries.map((e) => [e.label, e.target ?? e.present]), [["activity MainActivity", "MainActivity.onCreate"], ["screen RoomScreen", "RoomScreen"], ["main", "main"]]);
});

test("Xcode and Gradle test paths", () => {
  for (const p of ["AppTests/RoomTests.swift", "AppUITests/Helpers.swift", "app/src/test/java/a/ShopTest.kt", "engine/src/jvmTest/kotlin/a/TestRoom.kt", "engine/src/commonTest/kotlin/a/B.kt", "Sources/RoomTests.swift"]) assert.ok(isTestPath(p), p);
  for (const p of ["App/Models/Room.swift", "app/src/main/java/a/Contest.kt", "latest/Thing.swift", "App/Views/Testimonial.swift"]) assert.ok(!isTestPath(p), p);
});

test("Swift flow: guard, else-if, switch, loop with break, do/catch", () => {
  const ff = parseFile("App/Room.swift", SWIFT)!;
  const j = ff.functions.find((f) => f.name === "Room.join")!;
  const f = flowOf("App/Room.swift", SWIFT, j.name, j.start, j.end)!;
  assert.deepEqual(f.steps.map((s) => s.k), ["if", "if", "switch", "loop", "try", "do", "return"]);
  const guard = f.steps[0] as any;
  assert.equal(guard.cond, "!(!name.isEmpty)");
  assert.equal(guard.then[0].k, "throw");
  const elif = f.steps[1] as any;
  assert.equal(elif.cond, "members.contains(name)");
  assert.equal(elif.else[0].cond, "name.count > 20");
  const sw = f.steps[2] as any;
  assert.deepEqual(sw.cases.map((c: any) => c.label), ['"A", "B"', "default"]);
  assert.equal((f.steps[3] as any).body[0].then[0].word, "break");
  assert.equal((f.steps[4] as any).catch.param, "let e as SaveError");
  assert.deepEqual(f.types, { name: "String" });
  assert.ok(f.locals.includes("name") && f.locals.includes("m") && f.locals.includes("e"));
  assert.match(renderFlow(f), /case "A", "B"\s+→ log\(\)/);
});

test("Kotlin flow: if/else-if, when, try/catch/finally, expression bodies", () => {
  const ff = parseFile("Room.kt", KOTLIN)!;
  const j = ff.functions.find((f) => f.name === "Room.join")!;
  const f = flowOf("Room.kt", KOTLIN, j.name, j.start, j.end)!;
  assert.deepEqual(f.steps.map((s) => s.k), ["if", "switch", "try", "do", "return"]);
  const iff = f.steps[0] as any;
  assert.equal(iff.cond, "name.isBlank()");
  assert.equal(iff.then[0].k, "return");
  assert.equal(iff.else[0].cond, "name in members");
  const when = f.steps[1] as any;
  assert.equal(when.subject, "name.first()");
  assert.deepEqual(when.cases.map((c: any) => c.label), ["'A', 'B'", "else"]);
  const tr = f.steps[2] as any;
  assert.equal(tr.catch.param, "e: Exception");
  assert.deepEqual(tr.finally[0].calls, ["flush"]);
  assert.deepEqual(f.types, { name: "String" });

  const s = ff.functions.find((x) => x.name === "Room.score")!;
  const sf = flowOf("Room.kt", KOTLIN, s.name, s.start, s.end)!;
  assert.deepEqual(sf.steps.map((x) => [x.k, (x as any).value]), [["return", "x * 2"]]);
});

const git = (repo: string, ...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" }).toString();
function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

test("indexing a Swift + Kotlin repo links tests within each language", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-native-"));
  git(r, "init", "-q", "-b", "main");
  git(r, "config", "user.email", "t@example.com");
  git(r, "config", "user.name", "Tester");
  write(r, "App/Room.swift", SWIFT);
  write(r, "AppTests/RoomTests.swift", SWIFT_TEST);
  write(r, "engine/src/commonMain/kotlin/com/example/core/Room.kt", KOTLIN);
  write(r, "engine/src/jvmTest/kotlin/com/example/RoomTest.kt", KOTLIN_TEST);
  write(r, "tools/gen.go", "package main\nfunc main() {}\n");
  git(r, "add", "-A");
  git(r, "commit", "-q", "-m", "initial");
  const stats = await build(r);
  assert.equal(stats.testFiles, 2);
  assert.deepEqual(stats.skipped, [[".go", 1]]);
  const db = connect(r);
  const tests = (id: string) => JSON.parse((db.prepare("SELECT tests FROM functions WHERE id = ?").get(id) as any).tests);
  assert.deepEqual(tests("App/Room.swift::Room.join"), ["AppTests/RoomTests.swift"], "not the Kotlin test, though it calls join() too");
  assert.deepEqual(tests("App/Room.swift::Room.init"), ["AppTests/RoomTests.swift"], "Room(host:) is the initializer");
  assert.deepEqual(tests("engine/src/commonMain/kotlin/com/example/core/Room.kt::Room.join"), ["engine/src/jvmTest/kotlin/com/example/RoomTest.kt"]);
  db.close();
});

test("skipped code is counted by extension, vendored folders left out", () => {
  assert.deepEqual(skippedCode(["a.go", "b/c.go", "x.rs", "vendor/d.go", "node_modules/e/f.rs", "g.ts", "README.md"]), [[".go", 2], [".rs", 1]]);
});
