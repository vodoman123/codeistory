/**
 * Flowcharts a model draws (inference kind "chart"): what an entry point does, at the level a person explains it.
 *
 * The flow from code (e2e.ts) has every branch the syntax has: JSON or text output, progress messages, opening
 * the database. A model decides what matters and draws a small tree of steps, yes/no decisions, loops and
 * ends. Code keeps it honest:
 *   - every box cites `path:line` or `path:start-end` inside a function on the flow;
 *   - a decision cites a real if/switch/loop line, an end cites a real return or throw (or the entry's last line);
 *   - a box that opens a function names one on the flow;
 *   - every decision and exit in the entry's own code is either drawn or listed in `hidden` with its line,
 *     so a failure path can't vanish silently;
 *   - at most 24 boxes, each under 90 characters.
 * The chart is tied to the entry's code and the body of every function on the flow, so any change redraws it.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { e2eFlowSync, type E2E, type Expanded, type FlowStart } from "./e2e.ts";
import type { Step } from "./flow.ts";
import type { DB } from "./store.ts";

export interface ChartNode {
  k: "step" | "decision" | "loop" | "end";
  text: string;
  at: string; // "src/card.ts:156" or "src/card.ts:156-161"
  yes?: ChartNode[];
  no?: ChartNode[];
  body?: ChartNode[];
  bad?: boolean; // an end that's an error or a refusal
  fn?: string; // a function on the flow this box opens
}
export interface Chart {
  summary?: string; // what the entry does, in one sentence: the chart's start box
  steps: ChartNode[];
  hidden?: { what: string; at: string }[];
}

interface Facts {
  hash: string;
  flow: E2E;
  ranges: { path: string; start: number; end: number; fid?: string }[];
  decisions: Set<string>; // "path:line" of if/switch
  loops: Set<string>;
  exits: Set<string>; // return/throw
  rootDecisions: string[];
  rootExits: string[];
  rootEnd: string;
}

export const chartKey = (app: string, label: string) => `entry:${app}:${label}`;

function startOf(db: DB, target: string): FlowStart | null {
  const m = /^entry:([^:]*):(.+)$/.exec(target);
  if (!m) return null;
  const r = db.prepare("SELECT * FROM entries WHERE app = ? AND label = ? ORDER BY path, line LIMIT 1").get(m[1], m[2]) as any;
  if (!r) return null;
  return { app: r.app, kind: r.kind, label: r.label, path: r.path, line: r.line, targetId: r.target_id, span: r.span_start ? [r.span_start, r.span_end] : null, module: !!r.module };
}

const subSteps = (s: Step): Step[][] =>
  s.k === "if" ? [s.then, s.else ?? []] : s.k === "switch" ? s.cases.map((c) => c.body) : s.k === "loop" || s.k === "returnsFn" ? [s.body] : s.k === "try" ? [s.body, s.catch?.body ?? [], s.finally ?? []] : [];

/** Everything a chart for this entry may cite, and must account for. Parsers must be loaded. */
export function chartFacts(repo: string, db: DB, target: string): Facts | null {
  const start = startOf(db, target);
  if (!start) return null;
  let flow: E2E | null;
  try {
    flow = e2eFlowSync(repo, db, start, 3, 120);
  } catch {
    return null; // parsers not loaded, or the file is gone
  }
  if (!flow) return null;
  const f: Facts = { hash: "", flow, ranges: [], decisions: new Set(), loops: new Set(), exits: new Set(), rootDecisions: [], rootExits: [], rootEnd: `${flow.root.path}:${flow.root.end}` };
  const h = createHash("sha1");
  const seen = new Set<string>();
  const visit = (x: Expanded, root: boolean) => {
    const key = `${x.path}:${x.start}`;
    if (seen.has(key)) return;
    seen.add(key);
    f.ranges.push({ path: x.path, start: x.start, end: x.end, fid: x.fid });
    const row = x.fid ? (db.prepare("SELECT body_hash FROM functions WHERE id = ?").get(x.fid) as { body_hash: string } | undefined) : undefined;
    if (row) h.update(row.body_hash);
    else {
      try {
        h.update(readFileSync(join(repo, x.path), "utf8").split("\n").slice(x.start - 1, x.end).join("\n"));
      } catch {}
    }
    const walk = (steps: Step[]) => {
      for (const s of steps) {
        const at = `${x.path}:${s.line}`;
        if (s.k === "if" || s.k === "switch") (f.decisions.add(at), root && f.rootDecisions.push(at));
        if (s.k === "loop") f.loops.add(at);
        if (s.k === "return" || s.k === "throw") (f.exits.add(at), root && f.rootExits.push(at));
        for (const t of (s as any).targets ?? []) if (t.flow) visit(t.flow as Expanded, false);
        for (const b of subSteps(s)) walk(b);
      }
    };
    walk(x.steps);
  };
  visit(flow.root, true);
  f.hash = h.digest("hex").slice(0, 16);
  return f;
}

const AT = /^(.+):(\d+)(?:-(\d+))?$/;

/** Problems with a chart for these facts; empty when it can be stored. */
export function checkChart(chart: Chart, f: Facts): string[] {
  const errors: string[] = [];
  const cited: [string, number, number][] = [];
  let count = 0;
  const fids = new Set(f.ranges.map((r) => r.fid).filter(Boolean));
  const inFlow = (path: string, a: number, b: number) => f.ranges.some((r) => r.path === path && a >= r.start && b <= r.end);
  const parse = (at: string, what: string): [string, number, number] | null => {
    const m = AT.exec(at ?? "");
    if (!m) return (errors.push(`${what}: "at" must be path:line or path:start-end, got ${JSON.stringify(at)}`), null);
    const a = Number(m[2]);
    const b = m[3] ? Number(m[3]) : a;
    if (b < a || !inFlow(m[1], a, b)) return (errors.push(`${what}: ${at} isn't inside a function on this flow`), null);
    return [m[1], a, b];
  };
  const walk = (nodes: ChartNode[] | undefined, where: string) => {
    if (!Array.isArray(nodes)) return;
    nodes.forEach((n, i) => {
      const what = `${where}[${i}] "${String(n?.text ?? "").slice(0, 40)}"`;
      count++;
      if (!n || !["step", "decision", "loop", "end"].includes(n.k)) return void errors.push(`${what}: k must be step, decision, loop or end`);
      if (!n.text?.trim()) errors.push(`${what}: text is empty`);
      else if (n.text.length > 90) errors.push(`${what}: text over 90 characters`);
      const c = parse(n.at, what);
      if (c) {
        cited.push(c);
        const line = `${c[0]}:${c[1]}`;
        if (n.k === "decision" && ![...range(c)].some((l) => f.decisions.has(l))) errors.push(`${what}: a decision cites an if or switch (none at ${n.at})`);
        if (n.k === "loop" && ![...range(c)].some((l) => f.loops.has(l))) errors.push(`${what}: a loop cites a loop (none at ${n.at})`);
        if (n.k === "end" && ![...range(c)].some((l) => f.exits.has(l)) && line !== f.rootEnd && `${c[0]}:${c[2]}` !== f.rootEnd) errors.push(`${what}: an end cites a return or throw, or the entry's last line (none at ${n.at})`);
      }
      if (n.fn && !fids.has(n.fn)) errors.push(`${what}: fn ${n.fn} isn't a function on this flow`);
      if (n.k === "decision") (walk(n.yes, `${where}[${i}].yes`), walk(n.no, `${where}[${i}].no`));
      if (n.k === "loop") walk(n.body, `${where}[${i}].body`);
    });
  };
  const range = (c: [string, number, number]) => Array.from({ length: c[2] - c[1] + 1 }, (_, k) => `${c[0]}:${c[1] + k}`);
  if (!Array.isArray(chart?.steps) || !chart.steps.length) return ["steps must be a non-empty list"];
  if (chart.summary !== undefined && (typeof chart.summary !== "string" || chart.summary.length > 160)) errors.push("summary: one sentence, under 160 characters");
  walk(chart.steps, "steps");
  if (count > 24) errors.push(`${count} boxes: keep it to 24 or fewer (what a person would draw)`);
  for (const [i, h] of (chart.hidden ?? []).entries()) {
    const c = parse(h?.at, `hidden[${i}] "${String(h?.what ?? "").slice(0, 40)}"`);
    if (c) cited.push(c);
    if (!h?.what?.trim()) errors.push(`hidden[${i}]: say what was hidden`);
  }
  // Every decision and exit in the entry's own code is drawn or hidden on purpose.
  const covers = (at: string) => {
    const [p, l] = [at.slice(0, at.lastIndexOf(":")), Number(at.slice(at.lastIndexOf(":") + 1))];
    return cited.some(([cp, a, b]) => cp === p && l >= a && l <= b);
  };
  for (const at of [...new Set([...f.rootDecisions, ...f.rootExits])]) if (!covers(at)) errors.push(`${at}: a decision or exit in the entry's own code is neither drawn nor listed in hidden`);
  return errors;
}

/** The numbered outline a model reads to draw the chart. */
export function outlineOf(flow: E2E): string {
  const out: string[] = [];
  const seen = new Set<string>();
  const fn = (x: Expanded, ind: string) => {
    const key = `${x.path}:${x.start}`;
    out.push(`${ind}▾ ${x.name}  ${x.path}:${x.start}-${x.end}${x.fid ? `  fn=${x.fid}` : ""}${x.summary ? `  — ${x.summary}` : ""}`);
    if (seen.has(key)) return void out.push(`${ind}  (shown above)`);
    seen.add(key);
    const steps = (ss: Step[], ind2: string) => {
      for (const s of ss) {
        const calls = "calls" in s && s.calls.length ? `  calls ${s.calls.slice(0, 6).join(", ")}` : "";
        const what =
          s.k === "if" ? `if ${s.cond}` : s.k === "switch" ? `switch ${s.subject}` : s.k === "loop" ? `loop ${s.head}` : s.k === "return" ? `return ${s.value}` : s.k === "throw" ? `throw ${s.value}` : s.k === "try" ? "try" : s.k === "jump" ? s.word : s.k === "defines" ? `defines ${s.names.join(", ")}` : s.k === "returnsFn" ? `returns ${s.head} =>` : "do";
        out.push(`${ind2}${String(s.line).padStart(5)}  ${what}${calls}`);
        if (s.k === "if") {
          out.push(`${ind2}       then`);
          steps(s.then, ind2 + "    ");
          if (s.else) (out.push(`${ind2}       else`), steps(s.else, ind2 + "    "));
        } else if (s.k === "switch") for (const c of s.cases) (out.push(`${ind2}       case ${c.label}`), steps(c.body, ind2 + "    "));
        else if (s.k === "loop" || s.k === "returnsFn") steps(s.body, ind2 + "    ");
        else if (s.k === "try") {
          steps(s.body, ind2 + "    ");
          if (s.catch) (out.push(`${ind2}       catch ${s.catch.param}`), steps(s.catch.body, ind2 + "    "));
          if (s.finally) (out.push(`${ind2}       finally`), steps(s.finally, ind2 + "    "));
        }
        for (const t of (s as any).targets ?? []) if (t.flow) fn(t.flow, ind2 + "    ");
      }
    };
    steps(x.steps, ind + "  ");
  };
  fn(flow.root, "");
  return out.join("\n");
}

/** Entry points without a chart for their current code. */
export function pendingCharts(repo: string, db: DB, opts: { app?: string; limit?: number }, current: (target: string) => boolean) {
  const rows = (opts.app ? db.prepare("SELECT app, label FROM entries WHERE app = ?").all(opts.app) : db.prepare("SELECT app, label FROM entries").all()) as { app: string; label: string }[];
  const order = (l: string) => (/^(GET|POST|PUT|PATCH|DELETE|ANY) /.test(l) ? 0 : /^(command|tool|screen|cli) /.test(l) ? 1 : 2);
  const items: { kind: "chart"; target: string; outline: string }[] = [];
  let remaining = 0;
  const seen = new Set<string>();
  for (const r of rows.sort((a, b) => order(a.label) - order(b.label) || a.label.localeCompare(b.label))) {
    const target = chartKey(r.app, r.label);
    if (seen.has(target)) continue;
    seen.add(target);
    if (current(target)) continue;
    if (items.length >= (opts.limit ?? 10)) {
      remaining++;
      continue;
    }
    const f = chartFacts(repo, db, target);
    if (f) items.push({ kind: "chart", target, outline: outlineOf(f.flow) });
  }
  return { items, remaining };
}

/** A chart's boxes as flow steps, for the page's flowchart layout. */
export function parseChart(text: string): Chart | null {
  try {
    const c = JSON.parse(text);
    return Array.isArray(c?.steps) ? c : null;
  } catch {
    return null;
  }
}
