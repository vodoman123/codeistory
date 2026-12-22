/** .xcresult bundles: XCUITest screenshots (each with its test) and pass/fail, via a stand-in for xcrun. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const { initParsers } = await import("../src/parse.ts");
const { connect } = await import("../src/store.ts");
const { importShots } = await import("../src/testshots.ts");
const { loadShots } = await import("../src/shots.ts");
const { bundleResults } = await import("../src/xcresult.ts");
const { readJunit } = await import("../src/reqs.ts");
const { makeRepo } = await import("./helpers/native-app.ts");

const PNG = "89504e470d0a1a0a0000000d4948445200000001000000010806000000";
const PATH = process.env.PATH;

/** An `xcrun xcresulttool` that answers like Xcode's for one bundle with three tests. */
function fakeXcrun(): string {
  const bin = mkdtempSync(join(tmpdir(), "cis-fake-xcrun-"));
  const manifest = [
    { testIdentifier: "ShopTests/testBuy()", attachments: [
      { exportedFileName: "A1.png", suggestedHumanReadableName: "shop-bought_0_5435F396-4380-4EB3-B96D-CB1C78B6AC1A.png", timestamp: 1797649193.8 },
      { exportedFileName: "A2", suggestedHumanReadableName: "UI Snapshot 2026-12-18 at 10.02.40 PM" },
    ] },
    { testIdentifier: "ShopTests/testLocked()", attachments: [{ exportedFileName: "A3.png", suggestedHumanReadableName: "locked_0_9E13C0FF-3744-4C80-91E3-44D6799CF687.png", timestamp: 1797649100 }] },
    { testIdentifier: "HomeUITests/testOpen()", attachments: [{ exportedFileName: "A4.png", suggestedHumanReadableName: "M~Mobile~Lobby~First open_0_9E13C0FF-3744-4C80-91E3-44D6799CF688.png", timestamp: 1797649000 }] },
  ];
  const results = { testNodes: [{ nodeType: "Test Plan", name: "App", children: [{ nodeType: "UI test bundle", name: "AppUITests", children: [
    { nodeType: "Test Suite", name: "ShopTests", children: [
      { nodeType: "Test Case", name: "testBuy()", result: "Passed" },
      { nodeType: "Test Case", name: "testLocked()", result: "Failed" },
    ] },
    { nodeType: "Test Suite", name: "HomeUITests", children: [{ nodeType: "Test Case", name: "testOpen()", result: "Skipped" }] },
  ] }] }] };
  const script = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const a = process.argv.slice(2);
if (a[0] !== "xcresulttool") process.exit(1);
if (a[1] === "export") {
  const out = a[a.indexOf("--output-path") + 1];
  for (const n of ["A1.png", "A3.png", "A4.png"]) fs.writeFileSync(path.join(out, n), Buffer.from("${PNG}", "hex"));
  fs.writeFileSync(path.join(out, "A2"), "snapshot");
  fs.writeFileSync(path.join(out, "manifest.json"), ${JSON.stringify(JSON.stringify(manifest))});
} else if (a[1] === "get") {
  process.stdout.write(${JSON.stringify(JSON.stringify(results))});
}
`;
  writeFileSync(join(bin, "xcrun"), script);
  chmodSync(join(bin, "xcrun"), 0o755);
  return bin;
}

before(async () => {
  await initParsers();
  process.env.PATH = `${fakeXcrun()}:${PATH}`;
});
after(() => {
  process.env.PATH = PATH;
});

function bundle(): string {
  const b = join(mkdtempSync(join(tmpdir(), "cis-run-")), "UI.xcresult");
  mkdirSync(b);
  return b;
}

test("screenshots come out of the bundle, matched by name or by the test class, each with its test", async () => {
  const r = await makeRepo();
  const db = connect(r);
  const res = importShots(r, db, [bundle()]);
  assert.equal(res.files, 3, "the UI snapshot isn't a picture");
  const shop = loadShots(r).find((s) => s.label === "screen Shop")!;
  // shop-bought by its name; locked.png by the test class that took it (ShopTests → Shop); SwiftUI's Shop only
  assert.deepEqual(shop.gallery!.map((g) => [g.name, g.test]), [["shop-bought.png", "ShopTests/testBuy()"], ["locked.png", "ShopTests/testLocked()"]]);
  assert.equal(shop.path, "Notes/HomeView.swift");
  assert.equal(shop.gallery![0].at.slice(0, 4), "2026", "the attachment's own time");
  // its name says no screen, but HomeUITests took it: Home, the SwiftUI one (a bundle is Apple's)
  const home = loadShots(r).find((s) => s.label === "screen Home (iOS)")!;
  assert.deepEqual(home.gallery!.map((g) => g.test), ["HomeUITests/testOpen()"]);
  assert.deepEqual(res.unmatched, []);
  db.close();
});

test("each XCTest's result, named like a JUnit report", () => {
  assert.deepEqual(bundleResults(bundle()), [
    { name: "ShopTests testBuy", file: null, status: "pass" },
    { name: "ShopTests testLocked", file: null, status: "fail" },
    { name: "HomeUITests testOpen", file: null, status: "skip" },
  ]);
  const r = mkdtempSync(join(tmpdir(), "cis-res-"));
  assert.equal(readJunit(r, [bundle()]).length, 3, "reqs verify --junit takes the bundle too");
});

test("without Xcode, it says how to do it by hand", () => {
  process.env.PATH = "/nonexistent";
  try {
    assert.throws(() => bundleResults(bundle()), /needs Xcode's xcrun .* export the screenshots to a folder and use cis shots --from <folder>/);
  } finally {
    process.env.PATH = `${fakeXcrun()}:${PATH}`;
  }
});
