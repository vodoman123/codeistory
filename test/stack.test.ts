/** Import reads the stack from the project: the test runner, the dev server's address, the main app first. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { testRunners, devServer, appLines } = await import("../src/stack.ts");

function repo(files: Record<string, string>): string {
  const r = mkdtempSync(join(tmpdir(), "cis-stack-"));
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(r, p)), { recursive: true });
    writeFileSync(join(r, p), t);
  }
  return r;
}

test("the test runner comes from the project, not a guess", () => {
  const expo = repo({ "package.json": JSON.stringify({ scripts: { test: "jest --forceExit" }, devDependencies: { "jest-expo": "*" } }) });
  assert.deepEqual(testRunners(expo).map((r) => [r.name, r.installed]), [["Jest", false]]);
  const vite = repo({ "package.json": JSON.stringify({ devDependencies: { vitest: "*" } }), "node_modules/.bin/vitest": "" });
  assert.deepEqual(testRunners(vite).map((r) => [r.name, r.installed]), [["Vitest", true]]);
  const py = repo({ "pyproject.toml": "[tool.pytest.ini_options]\naddopts = '-q'\n" });
  assert.deepEqual(testRunners(py).map((r) => r.name), ["pytest"]);
  const native = repo({ "App.xcodeproj/project.pbxproj": "", "AppTests/A.swift": "", "android/build.gradle.kts": "", "android/gradlew": "" });
  assert.deepEqual(testRunners(native).map((r) => `${r.name} @ ${r.root}: ${r.how}`), ["XCTest @ .: xcodebuild test -scheme App -resultBundlePath Run.xcresult", "Gradle @ android: ./gradlew test"]);
  assert.deepEqual(testRunners(repo({ "README.md": "" })), []);
});

test("the dev server's address: an explicit port in its scripts, else the framework's default", () => {
  assert.equal(devServer(repo({ "package.json": JSON.stringify({ dependencies: { expo: "*" } }) }), "")?.url, "http://localhost:8081");
  assert.equal(devServer(repo({ "package.json": JSON.stringify({ devDependencies: { vite: "*" } }) }), "")?.url, "http://localhost:5173");
  assert.equal(devServer(repo({ "package.json": JSON.stringify({ dependencies: { next: "*" } }) }), "")?.url, "http://localhost:3000");
  assert.equal(devServer(repo({ "package.json": JSON.stringify({ scripts: { dev: "next dev -p 4000" }, dependencies: { next: "*" } }) }), "")?.url, "http://localhost:4000");
  assert.equal(devServer(repo({ "manage.py": "" }), "")?.url, "http://localhost:8000");
  assert.equal(devServer(repo({ "README.md": "" }), ""), null);
});

test("the main app first; a folder of small functions is one line", () => {
  const fns = Array.from({ length: 5 }, (_, i) => ({ name: `fn${i}`, dir: `supabase/functions/fn${i}`, files: 1, functions: 2 }));
  const lines = appLines([...fns, { name: "admin", dir: "admin", files: 20, functions: 80 }, { name: "mobile", dir: "", files: 120, functions: 400 }], (n) => (n === "mobile" ? 12 : n === "admin" ? 3 : 0));
  assert.deepEqual(lines.map((l) => l.label), ["mobile", "admin", "5 Supabase functions"]);
});
