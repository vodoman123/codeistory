/**
 * Xcode result bundles (.xcresult): the screenshots XCUITest attached, and each test's pass or fail, read with
 * Xcode's own `xcrun xcresulttool` (no other dependency). Screenshots go through the same matching as loose files
 * (testshots.ts), as Apple-platform screenshots, each with the test that took it.
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UserError } from "./store.ts";

const IMAGE = /\.(png|jpe?g|heic)$/i;

function xcresulttool(args: string[]): string {
  try {
    return execFileSync("xcrun", ["xcresulttool", ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { stderr?: string };
    if (err.code === "ENOENT" || /unable to find utility|xcrun: error/i.test(err.stderr ?? "")) {
      throw new UserError("reading .xcresult needs Xcode's xcrun (macOS with Xcode). Without it, export the screenshots to a folder and use cis shots --from <folder>.");
    }
    throw new UserError(`xcresulttool failed: ${(err.stderr ?? err.message).trim().split("\n")[0]}`);
  }
}

export interface BundleShot {
  path: string; // the exported file, renamed to its readable name
  test: string; // ShopTests/testAskToBuy()
  at: number; // ms
}

/**
 * The bundle's screenshots, exported into a temporary folder laid out as ios/<Suite>/<test>/<name>.png, so the
 * matcher sees a platform word and the test class (ShopTests → Shop) when the name alone doesn't say.
 */
export function bundleShots(bundle: string): { dir: string; shots: BundleShot[] } {
  const raw = mkdtempSync(join(tmpdir(), "cis-xcresult-"));
  xcresulttool(["export", "attachments", "--path", bundle, "--output-path", raw]);
  let manifest: { testIdentifier: string; attachments: { exportedFileName: string; suggestedHumanReadableName: string; timestamp?: number }[] }[] = [];
  try {
    manifest = JSON.parse(readFileSync(join(raw, "manifest.json"), "utf8"));
  } catch {
    return { dir: raw, shots: [] };
  }
  const dir = join(raw, "readable");
  const shots: BundleShot[] = [];
  for (const t of manifest) {
    const [suite, test] = t.testIdentifier.split("/");
    for (const a of t.attachments) {
      if (!IMAGE.test(a.exportedFileName)) continue; // UI snapshots and event logs aren't pictures
      // "shop-bought_0_5435F396-….png" → "shop-bought.png"
      const ext = a.exportedFileName.slice(a.exportedFileName.lastIndexOf("."));
      const name = a.suggestedHumanReadableName.replace(/\.(png|jpe?g|heic)$/i, "").replace(/_\d+_[0-9A-F-]{36}$/i, "").replace(/[/\\]/g, "-");
      const folder = join(dir, "ios", suite, (test ?? "").replace(/[^\w()-]/g, "_"));
      mkdirSync(folder, { recursive: true });
      const path = join(folder, name + ext);
      copyFileSync(join(raw, a.exportedFileName), path);
      const at = a.timestamp ? a.timestamp * 1000 : Date.now();
      utimesSync(path, at / 1000, at / 1000);
      shots.push({ path, test: t.testIdentifier, at });
    }
  }
  return { dir, shots };
}

interface Node {
  nodeType: string;
  name: string;
  result?: string;
  children?: Node[];
}

/** Each test's result, named "<Suite> <test>" the way JUnit reports name them (classname, then name). */
export function bundleResults(bundle: string): { name: string; file: null; status: "pass" | "fail" | "skip" }[] {
  const out: { name: string; file: null; status: "pass" | "fail" | "skip" }[] = [];
  const json = JSON.parse(xcresulttool(["get", "test-results", "tests", "--path", bundle])) as { testNodes: Node[] };
  const walk = (n: Node, suite: string) => {
    if (n.nodeType === "Test Case") {
      const r = (n.result ?? "").toLowerCase();
      out.push({ name: `${suite} ${n.name.replace(/\(\)$/, "")}`.trim(), file: null, status: /fail|error/.test(r) ? "fail" : /skip/.test(r) ? "skip" : "pass" });
      return;
    }
    for (const c of n.children ?? []) walk(c, n.nodeType === "Test Suite" ? n.name : suite);
  };
  for (const n of json.testNodes ?? []) walk(n, "");
  return out;
}
