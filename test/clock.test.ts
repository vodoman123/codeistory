/** The day the app thinks it is, and who asked for a screen that a first build touches (src/clock.ts, src/screens.ts). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { clockEnv } from "../src/clock.ts";
import { askers, type Covers } from "../src/screens.ts";
import { clockOf } from "../src/shots.ts";

test("today: the browser and the app's server start on the day the config names", () => {
  const cfg = { compare: { start: "x", today: "2027-03-01" } };
  const { browser, server } = clockOf(cfg);
  assert.equal(browser.toISOString(), "2027-03-01T10:00:00.000Z");
  const env = clockEnv(server, "--no-warnings");
  const js = "const d = new Date(); console.log(JSON.stringify([d.toISOString().slice(0, 13), Date().includes('2027'), new Date(Date.now()).getFullYear(), d instanceof Date, new Date(0).getTime(), new Date('2020-02-03').getUTCDate(), new (class extends Date { x() { return this.getFullYear(); } })().x(), d.constructor === Date]))";
  const said = execFileSync(process.execPath, ["-e", js], { encoding: "utf8", env: { ...process.env, ...env } });
  assert.deepEqual(JSON.parse(said), ["2027-03-01T10", true, 2027, true, 0, 3, 2027, true]);
  assert.match(env.NODE_OPTIONS, /^--no-warnings --require /);
  assert.ok(existsSync(JSON.parse(env.NODE_OPTIONS.split("--require ")[1])));
  // without one the server has the real date, and the browser a day that never moves
  assert.deepEqual([clockOf({}).server, clockEnv(null)], [null, {}]);
  for (const today of ["March 1", "2027-02-30", ""]) assert.throws(() => clockOf({ compare: { today } }), /"today" is a day, like "2027-03-01"/);
});

test("who asked: a requirement's first build may change a screen that was there", () => {
  const r = (id: string, planned: string[] | null): Covers => ({ id, title: id, flows: [{ name: "screen /" }], changed: false, planned });
  assert.deepEqual(askers([r("R-001", ["screen /"]), r("R-002", [])], false, ["screen /"]).map((x) => x.id), ["R-002"]);
  assert.deepEqual(askers([r("R-002", [])], false, ["screen /about"]), []);
});
