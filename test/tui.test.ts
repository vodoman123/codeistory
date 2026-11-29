/** The terminal view (#12), driven by keys: screens, navigation, filtering, and back. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { build } = await import("../src/indexer.ts");
const { connect } = await import("../src/store.ts");
const { Tui } = await import("../src/tui.ts");

function write(repo: string, rel: string, text: string) {
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), text);
}

test("map → file → function → flow, filtering, and back", async () => {
  const r = mkdtempSync(join(tmpdir(), "cis-tui-"));
  execFileSync("git", ["-C", r, "init", "-q", "-b", "main"]);
  write(r, "src/pay.ts", "export function pay(n) {\n  if (n < 0) throw new Error('negative');\n  return charge(n);\n}\nfunction charge(n) { return n; }\n");
  write(r, "src/util.ts", "export function fmt(n) {\n  return String(n);\n}\n");
  await build(r);
  const db = connect(r);
  const t = new Tui(r, db);
  t.width = 90;
  t.height = 14;
  await t.start();
  const screen = () => t.render().join("\n");
  assert.equal(t.render().length, 14, "exactly the terminal's height");
  assert.match(screen(), /› Map/);

  await t.key("m");
  assert.match(screen(), /^.*› Map/m);
  assert.match(screen(), /src\/pay\.ts|src\/util\.ts/);

  await t.key("/");
  for (const c of "pay") await t.key(c);
  await t.key("enter");
  assert.doesNotMatch(screen(), /src\/util\.ts/, "filtered to pay");
  await t.key("enter"); // open the file
  assert.match(screen(), /› pay\(\)/);
  await t.key("enter"); // open the function
  assert.match(screen(), /src\/pay\.ts :: pay/);
  assert.match(screen(), /f flow · h history/);
  await t.key("f");
  assert.match(screen(), /if n < 0\s+→ throw new Error\('negative'\)/);
  assert.match(screen(), /▾ charge\(\)/, "depth 1: its calls open");

  await t.key("left");
  await t.key("left");
  await t.key("left");
  assert.match(screen(), /› pay\.ts|src\/pay\.ts/, "back up the stack");
  await t.key("q");
  assert.ok(t.done);
  db.close();
});
