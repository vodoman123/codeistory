/**
 * Backtest: do careful-lane changes really need more fixes later? (#4)
 *
 * For every change on the default branch in the window, build the card exactly as `cis card` would have at
 * the time, using only history before it. Then look ahead in the change map: did a later commit that looks
 * like a fix change one of the functions this change touched, within `windowDays`? That is the label.
 *
 * The pass bar (docs/LANES.md): careful-lane changes need a later fix at least twice as often as quick-lane
 * ones. "Where to look" is scored too: when a change did need a fix, was a fixed function on its list?
 *
 * Only changes that touch function code count. A docs-only change is quick by rule and can't need a fix to
 * a function, so counting it would flatter the quick lane.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { cardStep, loadState, type Card } from "./card.ts";
import { EMPTY_TREE } from "./gitlog.ts";
import { DEFAULT_LANES, type Lane } from "./lanes.ts";
import { initParsers } from "./parse.ts";
import { UserError, connect, getMeta } from "./store.ts";

const EDIT_EVENT = `(e.changes LIKE '%"added"%' OR e.changes LIKE '%"body"%' OR e.changes LIKE '%"signature"%' OR e.changes LIKE '%"renamed"%')`;
const FIX_EVENT = `(e.changes LIKE '%"body"%' OR e.changes LIKE '%"signature"%')`;

export interface BacktestRow {
  sha: string;
  time: number;
  subject: string;
  lane: Lane;
  points: number;
  factors: Card["lane"]["factors"];
  changedFunctions: number;
  neededFix: boolean;
  fixedBy: string[]; // shas of the later fixes
  fixedFunctions: string[]; // ids at the time of the change
  whereToLook: string[];
  whereToLookHit: boolean | null; // null when no fix was needed
}

export interface LaneStats {
  changes: number;
  neededFix: number;
  rate: number;
  low: number; // 95% Wilson interval for the rate: small lanes get wide intervals
  high: number;
}

/** 95% Wilson score interval for k successes in n. */
export function wilson(k: number, n: number): [number, number] {
  if (!n) return [0, 1];
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

export interface BacktestReport {
  repo: string;
  laneVersion: number;
  windowDays: number;
  since: string;
  changes: number; // changes that touched function code
  skipped: number; // changes in the window that touched no function code
  lanes: Record<Lane, LaneStats>;
  ratio: number | null; // careful rate / quick rate
  passed: boolean | null; // ratio >= 2; null when a lane is empty
  separated: boolean | null; // careful's interval lies above quick's: the difference isn't just noise
  byPoints: { points: number; changes: number; neededFix: number }[];
  /**
   * Lanes within changes of similar size. A change touching more functions has more chances to touch one that
   * later gets fixed, so a lane that only tracks size would pass the headline check; this shows whether it
   * adds anything once size is held roughly fixed.
   */
  bySize: { size: string; lanes: Record<Lane, LaneStats> }[];
  /** Share of changed functions later fixed, by lane: the headline rate with the count effect removed. */
  perFunction: Record<Lane, { functions: number; fixed: number; rate: number }>;
  whereToLook: { fixedChanges: number; hits: number; hitRate: number | null; chance: number | null };
  seconds: number;
  rows: BacktestRow[];
}

export async function backtest(
  repo: string,
  opts: { since?: string; windowDays?: number; progress?: (msg: string) => void; lanes?: number } = {},
): Promise<BacktestReport> {
  const t0 = Date.now();
  const say = opts.progress ?? (() => {});
  const windowDays = opts.windowDays ?? 90;
  const since = opts.since ?? "1 year ago";
  await initParsers();
  const db = connect(repo);
  try {
    if (!getMeta(db).replay_head) throw new UserError("the backtest needs the change map: run `cis index --history` first");
    const commits = db.prepare("SELECT idx, sha, time, subject FROM commits ORDER BY idx").all() as {
      idx: number;
      sha: string;
      time: number;
      subject: string;
    }[];
    const last = commits.at(-1)!.time;
    const from = sinceToTime(since, last);
    const until = last - windowDays * 86400; // later changes haven't had the full window to need a fix yet
    // A contiguous run of positions, not a filter on time: commit times along the chain aren't always in
    // order, and each card step must start where the last one ended.
    const lo = commits.findIndex((c) => c.idx > 0 && c.time >= from);
    const hi = commits.findLastIndex((c) => c.time <= until);
    const inWindow = lo >= 0 && hi >= lo ? commits.slice(lo, hi + 1) : [];
    if (!inWindow.length) throw new UserError("no changes in the window: widen --since or shorten --window");
    say(`backtesting ${inWindow.length} changes (${since}, fixes within ${windowDays} days)`);

    const editedAt = db.prepare(`SELECT e.lid, e.fid FROM fn_events e WHERE e.idx = ? AND ${EDIT_EVENT}`);
    const laterFix = db.prepare(
      `SELECT DISTINCT c.sha FROM fn_events e JOIN commits c USING (idx)
       WHERE e.lid = ? AND e.idx > ? AND c.time <= ? AND c.is_fix = 1 AND ${FIX_EVENT}`,
    );

    // Start from the commit before the window; at the repository's first commit, from nothing.
    const prev = commits.find((c) => c.idx === inWindow[0].idx - 1);
    const start = prev?.sha ?? EMPTY_TREE;
    const state = loadState(repo, db, start);
    let headSha = start;
    const rows: BacktestRow[] = [];
    let skipped = 0;
    const every = Math.max(50, Math.ceil(inWindow.length / 10));
    for (const [n, c] of inWindow.entries()) {
      if (n && n % every === 0) say(`  ${n}/${inWindow.length} (${Math.round((Date.now() - t0) / 1000)}s)`);
      const base = headSha; // the previous commit on the chain: where the state is now
      const card = cardStep(state, { base, head: c.sha, baseRef: base.slice(0, 7), headRef: c.sha.slice(0, 7) }, { lanes: opts.lanes ?? DEFAULT_LANES });
      headSha = c.sha;
      const edited = editedAt.all(c.idx) as { lid: number; fid: string }[];
      if (!card.lane.inputs.codeChanged || !edited.length) {
        skipped++;
        continue;
      }
      const fixedBy = new Set<string>();
      const fixedFunctions: string[] = [];
      for (const { lid, fid } of edited) {
        const fixes = laterFix.all(lid, c.idx, c.time + windowDays * 86400) as { sha: string }[];
        if (!fixes.length) continue;
        fixedFunctions.push(fid);
        for (const f of fixes) fixedBy.add(f.sha);
      }
      const look = card.whereToLook.map((w) => w.id);
      rows.push({
        sha: c.sha,
        time: c.time,
        subject: c.subject,
        lane: card.lane.lane,
        points: card.lane.points,
        factors: card.lane.factors,
        changedFunctions: edited.length,
        neededFix: fixedFunctions.length > 0,
        fixedBy: [...fixedBy],
        fixedFunctions,
        whereToLook: look,
        whereToLookHit: fixedFunctions.length ? fixedFunctions.some((f) => look.includes(f)) : null,
      });
    }
    return summarize(repo, rows, skipped, { since, windowDays, seconds: (Date.now() - t0) / 1000, laneVersion: opts.lanes ?? DEFAULT_LANES });
  } finally {
    db.close();
  }
}

function sinceToTime(since: string, last: number): number {
  const rel = /^(\d+)\s*(day|week|month|year)s?\s+ago$/.exec(since.trim());
  if (rel) {
    const unit = { day: 1, week: 7, month: 30, year: 365 }[rel[2] as "day"];
    return last - Number(rel[1]) * unit * 86400;
  }
  if (since === "all") return 0;
  const t = Date.parse(since);
  if (Number.isNaN(t)) throw new UserError(`can't read --since '${since}' (try "1 year ago" or 2025-01-01)`);
  return Math.floor(t / 1000);
}

export function summarize(
  repo: string,
  rows: BacktestRow[],
  skipped: number,
  meta: { since: string; windowDays: number; seconds: number; laneVersion?: number },
): BacktestReport {
  const laneIn = (pool: BacktestRow[], l: Lane): LaneStats => {
    const r = pool.filter((x) => x.lane === l);
    const fixed = r.filter((x) => x.neededFix).length;
    const [low, high] = wilson(fixed, r.length);
    return { changes: r.length, neededFix: fixed, rate: r.length ? fixed / r.length : 0, low, high };
  };
  const lanesOf = (pool: BacktestRow[]) => ({ quick: laneIn(pool, "quick"), normal: laneIn(pool, "normal"), careful: laneIn(pool, "careful") });
  const lanes = lanesOf(rows);
  const SIZES: [string, (n: number) => boolean][] = [
    ["1 function", (n) => n === 1],
    ["2–3 functions", (n) => n >= 2 && n <= 3],
    ["4–9 functions", (n) => n >= 4 && n <= 9],
    ["10+ functions", (n) => n >= 10],
  ];
  const bySize = SIZES.map(([size, f]) => ({ size, lanes: lanesOf(rows.filter((r) => f(r.changedFunctions))) }));
  const perLaneFn = (l: Lane) => {
    const r = rows.filter((x) => x.lane === l);
    const functions = r.reduce((s, x) => s + x.changedFunctions, 0);
    const fixed = r.reduce((s, x) => s + x.fixedFunctions.length, 0);
    return { functions, fixed, rate: functions ? fixed / functions : 0 };
  };
  const perFunction = { quick: perLaneFn("quick"), normal: perLaneFn("normal"), careful: perLaneFn("careful") };
  const ratio = lanes.quick.changes && lanes.careful.changes && lanes.quick.rate > 0 ? lanes.careful.rate / lanes.quick.rate : null;
  const points = new Map<number, { changes: number; neededFix: number }>();
  for (const r of rows) {
    const p = points.get(r.points) ?? { changes: 0, neededFix: 0 };
    p.changes++;
    p.neededFix += +r.neededFix;
    points.set(r.points, p);
  }
  const fixed = rows.filter((r) => r.neededFix);
  const hits = fixed.filter((r) => r.whereToLookHit).length;
  // Chance: picking up to three of the changed functions at random would include a fixed one this often.
  const chance = fixed.length
    ? fixed.reduce((s, r) => s + hitChance(r.changedFunctions, r.fixedFunctions.length, Math.min(3, r.changedFunctions)), 0) / fixed.length
    : null;
  return {
    repo,
    laneVersion: meta.laneVersion ?? DEFAULT_LANES,
    windowDays: meta.windowDays,
    since: meta.since,
    changes: rows.length,
    skipped,
    lanes,
    ratio,
    passed: ratio === null ? null : ratio >= 2,
    separated: ratio === null ? null : lanes.careful.low > lanes.quick.high,
    byPoints: [...points].sort((a, b) => a[0] - b[0]).map(([p, v]) => ({ points: p, ...v })),
    bySize,
    perFunction,
    whereToLook: { fixedChanges: fixed.length, hits, hitRate: fixed.length ? hits / fixed.length : null, chance },
    seconds: Math.round(meta.seconds * 10) / 10,
    rows,
  };
}

/** P(a random pick of k from n includes at least one of the m fixed ones). */
function hitChance(n: number, m: number, k: number): number {
  if (m <= 0) return 0;
  let none = 1;
  for (let i = 0; i < k; i++) none *= Math.max(0, n - m - i) / (n - i);
  return 1 - none;
}

const pct = (x: number | null) => (x === null ? "—" : `${Math.round(x * 100)}%`);

export function renderBacktest(r: BacktestReport): string {
  const out = [
    `Backtest of lanes v${r.laneVersion}: ${r.changes} changes that touched function code (${r.since}; ${r.skipped} others skipped)`,
    `Label: a later fix commit changed one of the same functions within ${r.windowDays} days`,
    "",
    `  lane      changes   needed a fix   95% interval`,
  ];
  for (const l of ["quick", "normal", "careful"] as Lane[]) {
    const s = r.lanes[l];
    out.push(
      `  ${l.padEnd(8)}  ${String(s.changes).padStart(7)}   ${String(s.neededFix).padStart(5)} ${`(${pct(s.rate)})`.padStart(6)}   ${s.changes ? `${pct(s.low)}–${pct(s.high)}` : "—"}`,
    );
  }
  out.push("");
  if (r.ratio === null) out.push("Careful vs quick: not enough changes in both lanes to compare.");
  else
    out.push(
      `Careful vs quick: ${r.ratio.toFixed(2)}× as likely to need a fix · pass bar 2× · ${r.passed ? "PASS" : "FAIL"}` +
        (r.separated ? "" : " (intervals overlap: too few changes to be sure)"),
    );
  const w = r.whereToLook;
  if (w.fixedChanges)
    out.push(
      `Where to look: listed a function that later needed a fix in ${w.hits} of ${w.fixedChanges} changes (${pct(w.hitRate)}; chance ${pct(w.chance)})`,
    );
  out.push("", "Within similar size (does the lane add anything beyond size?)");
  for (const b of r.bySize) {
    const cell = (l: Lane) => (b.lanes[l].changes ? `${pct(b.lanes[l].rate)} of ${b.lanes[l].changes}` : "—");
    out.push(`  ${b.size.padEnd(14)} quick ${cell("quick").padEnd(10)} normal ${cell("normal").padEnd(10)} careful ${cell("careful")}`);
  }
  const f = r.perFunction;
  out.push(
    `Per changed function, later fixed: quick ${pct(f.quick.rate)} · normal ${pct(f.normal.rate)} · careful ${pct(f.careful.rate)}`,
    `(${r.seconds}s)`,
  );
  return out.join("\n");
}

export function saveReport(repo: string, r: BacktestReport): string {
  const path = join(repo, ".codeistory", `backtest-v${r.laneVersion}.json`);
  writeFileSync(path, JSON.stringify(r, null, 2));
  return path;
}
