/**
 * Which day the app thinks it is, when codeistory.shots.json says so ("compare": { "today": "2027-03-01" }): what the
 * server makes of a date is then the same every time. Loaded into each of the app's own Node processes before its code;
 * the clock goes on running from there.
 */

import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLOCK = `const shift = Number(process.env.CIS_CLOCK_SHIFT);
if (shift) {
  const Real = Date;
  const now = Real.now.bind(Real);
  Real.now = () => now() + shift;
  globalThis.Date = new Proxy(Real, {
    construct: (t, args, as) => Reflect.construct(t, args.length ? args : [Real.now()], as),
    apply: () => new Real(Real.now()).toString(),
  });
  Real.prototype.constructor = globalThis.Date;
}
`;
let file: string | null = null;

/** What to add to the environment of an app so that it starts on this day. */
export function clockEnv(today: Date | null, options = ""): Record<string, string> {
  if (!today) return {};
  if (!file) {
    file = join(tmpdir(), `cis-clock-${process.pid}.cjs`);
    writeFileSync(file, CLOCK);
    process.once("exit", () => rmSync(file!, { force: true }));
  }
  return { CIS_CLOCK_SHIFT: String(today.getTime() - Date.now()), NODE_OPTIONS: `${options} --require ${JSON.stringify(file)}`.trim() };
}
