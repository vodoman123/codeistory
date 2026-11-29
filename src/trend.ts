/**
 * Codebase health over time (#25), from the change map: no re-parsing.
 *
 * The replay stored each function's facts after every change (fn_events). Walking those events in commit
 * order, and snapshotting at the end of each period, gives per-file and per-folder series: functions, public
 * functions, untested and undocumented public functions, open gaps, and fix commits in the period. A period
 * with no commits repeats the last values. Coverage isn't known for past commits, so it isn't a series.
 */

import type { DB } from "./store.ts";
import { UserError } from "./store.ts";

export interface Point {
  functions: number;
  public: number;
  untested: number;
  undocumented: number;
  gaps: number;
  fixes: number; // fix commits in the period that changed something here
}

export interface Trend {
  every: "week" | "month";
  periods: string[]; // period end dates, oldest first
  series: Record<string, Point[]>; // "" is the whole repo; folders end without a slash; files are full paths
}

const DAY = 86400;

function periodEnds(from: number, to: number, every: "week" | "month"): number[] {
  const ends: number[] = [];
  const d = new Date(from * 1000);
  d.setUTCHours(0, 0, 0, 0);
  if (every === "week") {
    d.setUTCDate(d.getUTCDate() + ((7 - d.getUTCDay()) % 7)); // the Sunday on or after `from`
    for (let t = d.getTime() / 1000 + DAY - 1; t < to + 7 * DAY; t += 7 * DAY) ends.push(t);
  } else {
    d.setUTCDate(1);
    for (;;) {
      d.setUTCMonth(d.getUTCMonth() + 1);
      const t = d.getTime() / 1000 - 1;
      ends.push(t);
      if (t >= to) break;
    }
  }
  return ends;
}

/** Folders (and the repo root "") a file rolls up into, plus the file itself. */
function keysOf(path: string): string[] {
  const parts = path.split("/");
  const out = [""];
  for (let i = 1; i < parts.length; i++) out.push(parts.slice(0, i).join("/"));
  out.push(path);
  return out;
}

export function trend(db: DB, opts: { every?: "week" | "month"; since?: string; prefix?: string; filesToo?: boolean } = {}): Trend {
  if (!db.prepare("SELECT 1 FROM meta WHERE key = 'replay_head'").get()) {
    throw new UserError("trends need the change map: run `cis index --history` (or --since <date>)");
  }
  const every = opts.every ?? "week";
  const commits = db.prepare("SELECT idx, time, is_fix FROM commits ORDER BY idx").all() as { idx: number; time: number; is_fix: number }[];
  if (commits.length < 2) throw new UserError("the change map has too few commits for a trend");
  const first = commits.find((c) => c.idx > 0)?.time ?? commits[0].time;
  const last = Math.max(...commits.map((c) => c.time));
  const sinceT = opts.since ? Date.parse(opts.since) / 1000 : first;
  if (Number.isNaN(sinceT)) throw new UserError(`can't read --since '${opts.since}' (try 2025-01-01)`);
  const ends = periodEnds(Math.max(first, sinceT), last, every);
  const prefix = opts.prefix ?? "";
  const want = (path: string) => !prefix || path === prefix || path.startsWith(prefix.replace(/\/$/, "") + "/");

  const events = db
    .prepare("SELECT lid, idx, fid, changes, exported, nested, tests, gaps FROM fn_events ORDER BY idx, lid")
    .all() as { lid: number; idx: number; fid: string; changes: string; exported: number; nested: number; tests: string; gaps: string }[];
  const byIdx = new Map<number, typeof events>();
  for (const e of events) byIdx.set(e.idx, [...(byIdx.get(e.idx) ?? []), e]);

  // live state: lineage → its file and facts
  const live = new Map<number, { path: string; pub: boolean; untested: boolean; undoc: boolean; gaps: number }>();
  const series: Record<string, Point[]> = {};
  const fixesInPeriod = new Map<string, number>();
  let p = 0;
  const snapshot = () => {
    const agg = new Map<string, Point>();
    for (const f of live.values()) {
      if (!want(f.path)) continue;
      for (const k of opts.filesToo === false ? keysOf(f.path).slice(0, -1) : keysOf(f.path)) {
        let a = agg.get(k);
        if (!a) agg.set(k, (a = { functions: 0, public: 0, untested: 0, undocumented: 0, gaps: 0, fixes: 0 }));
        a.functions++;
        a.public += +f.pub;
        a.untested += +f.untested;
        a.undocumented += +f.undoc;
        a.gaps += f.gaps;
      }
    }
    for (const [k, n] of fixesInPeriod) {
      let a = agg.get(k);
      if (!a) agg.set(k, (a = { functions: 0, public: 0, untested: 0, undocumented: 0, gaps: 0, fixes: 0 }));
      a.fixes = n;
    }
    for (const [k, a] of agg) {
      if (!series[k]) series[k] = Array.from({ length: p }, () => ({ functions: 0, public: 0, untested: 0, undocumented: 0, gaps: 0, fixes: 0 }));
      series[k].push(a);
    }
    for (const k of Object.keys(series)) if (series[k].length < p + 1) series[k].push({ functions: 0, public: 0, untested: 0, undocumented: 0, gaps: 0, fixes: 0 });
    fixesInPeriod.clear();
    p++;
  };

  const len = (every === "week" ? 7 : 31) * DAY;
  for (const c of commits) {
    while (p < ends.length && c.time > ends[p]) snapshot(); // close every period this commit lies past
    const periodStart = p > 0 ? ends[p - 1] : ends[0] - len;
    const counts = c.time > periodStart && p < ends.length;
    for (const e of byIdx.get(c.idx) ?? []) {
      const changes: string[] = JSON.parse(e.changes);
      const path = e.fid.split("::")[0];
      if (changes.includes("removed")) live.delete(e.lid);
      else {
        const gaps: string[] = JSON.parse(e.gaps);
        live.set(e.lid, { path, pub: !!e.exported && !e.nested, untested: gaps.includes("no-tests"), undoc: gaps.includes("no-doc"), gaps: gaps.length });
      }
    }
    if (counts && c.is_fix) {
      const touched = new Set<string>();
      for (const e of byIdx.get(c.idx) ?? []) {
        if (/"body"|"signature"/.test(e.changes)) for (const k of keysOf(e.fid.split("::")[0])) touched.add(k);
      }
      for (const k of touched) fixesInPeriod.set(k, (fixesInPeriod.get(k) ?? 0) + 1);
    }
  }
  while (p < ends.length) snapshot();
  const periods = ends.map((t) => new Date(t * 1000).toISOString().slice(0, 10));
  return { every, periods, series };
}

const SPARK = "▁▂▃▄▅▆▇█";

export function sparkline(values: number[]): string {
  if (!values.length) return "";
  if (values.length === 1) return SPARK[values[0] > 0 ? 3 : 0];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  return values.map((v) => (hi === lo ? SPARK[values.some((x) => x > 0) ? 3 : 0] : SPARK[Math.round(((v - lo) / (hi - lo)) * 7)])).join("");
}

/** "Rising": gaps went up in most of the recent steps, not just once (alert on slopes, not thresholds). */
export function rising(values: number[]): boolean {
  if (values.length < 3) return false;
  let up = 0;
  let down = 0;
  for (let i = 1; i < values.length; i++) {
    if (values[i] > values[i - 1]) up++;
    else if (values[i] < values[i - 1]) down++;
  }
  return up >= 3 && up > down * 2 && values.at(-1)! > values[0];
}

export function renderTrend(t: Trend, opts: { prefix?: string; limit?: number; window?: number } = {}): string {
  const n = opts.window ?? 8;
  const prefix = (opts.prefix ?? "").replace(/\/$/, "");
  const depth = prefix ? prefix.split("/").length + 1 : 1;
  const keys = Object.keys(t.series).filter((k) => {
    if (k === prefix) return true;
    if (prefix && !k.startsWith(prefix + "/")) return false;
    return k.split("/").length === depth && !/\.[a-z]+$/i.test(k) ? true : k.split("/").length === depth;
  });
  const rows = keys
    .map((k) => {
      const s = t.series[k].slice(-n);
      const gaps = s.map((x) => x.gaps);
      const now = s.at(-1)!;
      return { k, gaps, now, delta: now.gaps - s[0].gaps, fixes: s.reduce((a, x) => a + x.fixes, 0), rise: rising(gaps) };
    })
    .filter((r) => r.now.functions > 0)
    .sort((a, b) => (a.k === prefix ? -1 : b.k === prefix ? 1 : b.now.gaps - a.now.gaps));
  const w = Math.min(Math.max(...rows.map((r) => (r.k || ".").length), 6), 44);
  const out = [`Open gaps over the last ${Math.min(n, t.periods.length)} ${t.every}s (to ${t.periods.at(-1)}):`, ""];
  for (const r of rows.slice(0, opts.limit ?? 25)) {
    const name = (r.k || ".") + (r.k && !/\.[a-z]+$/i.test(r.k) ? "/" : "");
    const delta = r.delta > 0 ? `+${r.delta}` : String(r.delta);
    out.push(`  ${name.padEnd(w + 1)}  ${String(r.now.gaps).padStart(4)} gaps (${delta.padStart(3)})  ${sparkline(r.gaps)}  ${String(r.now.untested).padStart(3)} untested · ${r.fixes} fix${r.fixes === 1 ? "" : "es"}${r.rise ? "   rising" : ""}`);
  }
  out.push("", "Gaps are public functions with no tests or no doc, as known at each point (coverage isn't known for the past).");
  return out.join("\n");
}
