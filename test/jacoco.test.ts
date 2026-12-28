/** JaCoCo and Kover coverage reports (src/coverage.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findReports, readBranches, readReport } from "../src/coverage.ts";

const XML = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE report PUBLIC "-//JACOCO//DTD Report 1.1//EN" "report.dtd">
<report name="app"><group name="lib"><package name="com/acme/shop"><class name="com/acme/shop/Cart" sourcefilename="Cart.kt"><method name="add" desc="()V" line="3"><counter type="LINE" missed="0" covered="1"/></method></class>
<sourcefile name="Cart.kt"><line nr="3" mi="0" ci="4" mb="1" cb="3"/><line nr="4" mi="2" ci="0" mb="0" cb="0"/><counter type="LINE" missed="1" covered="1"/></sourcefile>
<sourcefile name="Empty.kt"/><sourcefile name="Util.kt"><line nr="1" mi="0" ci="1" mb="0" cb="0"/></sourcefile></package></group>
<package name="com/acme/flat"><sourcefile name="Short.kt"><line nr="9" mi="0" ci="1" mb="0" cb="2"/></sourcefile></package></report>`;

test("jacoco: lines and branches, matched by package, or by name when the folders are left out", () => {
  const repo = mkdtempSync(join(tmpdir(), "cis-jacoco-"));
  const report = join(repo, "lib/build/reports/kover");
  mkdirSync(report, { recursive: true });
  writeFileSync(join(report, "report.xml"), XML);
  const known = new Set(["lib/src/main/kotlin/com/acme/shop/Cart.kt", "lib/src/main/kotlin/com/acme/old/Cart.kt", "lib/src/main/kotlin/Short.kt", "a/Util.kt", "b/Util.kt"]);
  assert.deepEqual(findReports(repo), [], "a module's report is looked for only where there's a module");
  const [found] = findReports(repo, ["lib/build.gradle.kts", ...known]);
  assert.equal(found, join(report, "report.xml"));
  assert.deepEqual(
    [...readReport(found, repo, known)].map(([p, l]) => [p, [...l]]),
    [["lib/src/main/kotlin/com/acme/shop/Cart.kt", [[3, 1], [4, 0]]], ["lib/src/main/kotlin/Short.kt", [[9, 1]]]],
    "Util.kt could be either, so neither",
  );
  const b = readBranches(found, repo, known);
  assert.deepEqual(b.get("lib/src/main/kotlin/com/acme/shop/Cart.kt")!.get(3), { arms: null, covered: 3, total: 4 });
  assert.equal(b.get("lib/src/main/kotlin/com/acme/shop/Cart.kt")!.has(4), false);
});
