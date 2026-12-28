/** Copying an app to run it: linked packages still resolve, and what went wrong isn't lost among stack lines. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyRepo, tail } from "../src/noticed.ts";

test("a copy follows a relative node_modules link, which would point nowhere from there", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "cis-relink-")));
  try {
    mkdirSync(join(dir, "a", "node_modules", "left"), { recursive: true });
    mkdirSync(join(dir, "a", "app"));
    writeFileSync(join(dir, "a", "app", "x.js"), "");
    symlinkSync("../node_modules", join(dir, "a", "app", "node_modules"));
    copyRepo(join(dir, "a", "app"), join(dir, "copy"));
    assert.ok(existsSync(join(dir, "copy", "node_modules", "left")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the end of an error keeps the line that says what's wrong", () => {
  const out = tail("Error: Cannot find package 'express'\n" + "    at resolve (node:internal:1:1)\n".repeat(20) + "  code: 'ERR_MODULE_NOT_FOUND'\n");
  assert.match(out, /Cannot find package 'express'/);
  assert.doesNotMatch(out, /at resolve/);
});
