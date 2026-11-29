/**
 * Review lanes, version 0. The formula is docs/LANES.md; this file implements exactly that and nothing
 * more. Weights are frozen until the backtest (#4) has run: change them only with a new version of the doc.
 */

export const LANE_VERSION = 0;

export type Lane = "quick" | "normal" | "careful";

export interface LaneInputs {
  codeChanged: boolean; // any source function added, changed, renamed or removed
  sourceLines: number; // lines added + deleted in source files
  maxPastFixes: number;
  untested: number; // changed or added public functions with no tests after, or that lost tests
  maxCallers: number;
  ownerGroups: number;
}

export interface LaneResult {
  version: number;
  lane: Lane;
  points: number;
  factors: { size: number; hotspot: number; untested: number; reach: number; spread: number };
  inputs: LaneInputs;
}

const band = (n: number, cuts: number[]) => cuts.filter((c) => n >= c).length;

export function laneOf(inputs: LaneInputs): LaneResult {
  const factors = {
    size: band(inputs.sourceLines, [50, 300, 1000]),
    hotspot: band(inputs.maxPastFixes, [1, 3]),
    untested: band(inputs.untested, [1, 3]),
    reach: band(inputs.maxCallers, [5, 20]),
    spread: band(inputs.ownerGroups, [2, 3]),
  };
  const points = Object.values(factors).reduce((a, b) => a + b, 0);
  const lane: Lane = !inputs.codeChanged || points <= 1 ? "quick" : points <= 4 ? "normal" : "careful";
  return { version: LANE_VERSION, lane, points, factors, inputs };
}

/** The factors that put a change in its lane, in words, largest first. */
export function laneReasons(r: LaneResult): string[] {
  const i = r.inputs;
  const words: [number, string][] = [
    [r.factors.size, `${i.sourceLines} lines`],
    [r.factors.hotspot, `hotspot (${i.maxPastFixes} past fix${i.maxPastFixes === 1 ? "" : "es"})`],
    [r.factors.untested, `${i.untested} untested function${i.untested === 1 ? "" : "s"}`],
    [r.factors.reach, `${i.maxCallers} callers`],
    [r.factors.spread, `${i.ownerGroups} owner groups`],
  ];
  return words.filter(([p]) => p > 0).sort((a, b) => b[0] - a[0]).map(([, w]) => w);
}

export interface LookInputs {
  pastFixes: number;
  untestedPublic: boolean;
  lostTests: boolean;
  callers: number;
  lines: number;
}

/** Per-function risk for "where to look", with its two largest contributions as the reason. */
export function lookRisk(f: LookInputs): { risk: number; reason: string } {
  const parts: [number, string][] = [
    [2 * Math.min(f.pastFixes, 5), `${f.pastFixes} past fix${f.pastFixes === 1 ? "" : "es"}`],
    [f.untestedPublic ? 3 : 0, "no tests"],
    [f.lostTests ? 3 : 0, "lost tests"],
    [Math.min(f.callers, 20) / 5, `${f.callers} caller${f.callers === 1 ? "" : "s"}`],
    [Math.min(f.lines / 50, 4), `${f.lines} lines`],
  ];
  const risk = parts.reduce((s, [p]) => s + p, 0);
  const reason = parts
    .filter(([p]) => p > 0)
    .sort((a, b) => b[0] - a[0])
    .slice(0, 2)
    .map(([, w]) => w)
    .join(" · ");
  return { risk: Math.round(risk * 100) / 100, reason };
}
