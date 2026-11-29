/**
 * Review lanes, version 0. The formula is docs/LANES.md; this file implements exactly that and nothing
 * more. Weights are frozen until the backtest (#4) has run: change them only with a new version of the doc.
 */

export const LANE_VERSION = 0; // the version laneOf() implements
/** The lane formula cards use unless asked otherwise: v1 since it beat v0 on the held-out repos (docs/BACKTEST.md). */
export const DEFAULT_LANES = 1;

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
  factors: Record<string, number>; // v0: size, hotspot, untested, reach, spread · v1: riskiest, risky, size, spread
  inputs: LaneInputs;
  riskiest?: { name: string; risk: number; why: string[] }; // v1
  riskyCount?: number; // v1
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

/** Per changed function, for lanes v1. */
export interface FnRisk {
  name: string;
  pastFixes: number;
  untestedOrLost: boolean; // public with no tests after the change, or lost tests
  callers: number;
}

/** Lanes v1 (docs/LANES.md, "version 1"): from the riskiest functions, with size and spread capped at 1. */
export function laneOfV1(fns: FnRisk[], inputs: LaneInputs): LaneResult {
  const scored = fns.map((f) => {
    const why: string[] = [];
    let risk = 2 * Math.min(f.pastFixes, 3);
    if (f.pastFixes) why.push(`${f.pastFixes} past fix${f.pastFixes === 1 ? "" : "es"}`);
    if (f.untestedOrLost) {
      risk += 2;
      why.push("no tests");
    }
    const reach = band(f.callers, [5, 20]);
    risk += reach;
    if (reach) why.push(`${f.callers} callers`);
    return { name: f.name, risk, why };
  });
  const top = scored.sort((a, b) => b.risk - a.risk || a.name.localeCompare(b.name))[0];
  const risky = scored.filter((s) => s.risk >= 4).length;
  const factors = {
    riskiest: band(top?.risk ?? 0, [2, 4, 7]), // tuning change 1 (docs/LANES.md): the top band needs two kinds of risk
    risky: band(risky, [1, 3]),
    size: band(inputs.sourceLines, [300]),
    spread: band(inputs.ownerGroups, [3]),
  };
  const points = Object.values(factors).reduce((a, b) => a + b, 0);
  const lane: Lane = !inputs.codeChanged || points <= 1 ? "quick" : points <= 3 ? "normal" : "careful";
  return { version: 1, lane, points, factors, inputs, riskiest: top, riskyCount: risky };
}

/** The factors that put a change in its lane, in words, largest first. */
export function laneReasons(r: LaneResult): string[] {
  if (r.version === 1) {
    const out: [number, string][] = [];
    if (r.riskiest && r.factors.riskiest) out.push([r.factors.riskiest, `riskiest: ${r.riskiest.name}() (${r.riskiest.why.join(", ")})`]);
    if (r.factors.risky) out.push([r.factors.risky, `${r.riskyCount} risky function${r.riskyCount === 1 ? "" : "s"}`]);
    if (r.factors.size) out.push([r.factors.size, `${r.inputs.sourceLines} lines`]);
    if (r.factors.spread) out.push([r.factors.spread, `${r.inputs.ownerGroups} owner groups`]);
    return out.sort((a, b) => b[0] - a[0]).map(([, w]) => w);
  }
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
