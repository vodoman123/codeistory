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
  k: "step" | "decision" | "loop" | "end" | "next"; // next: skip to the next item of a loop (a continue or break)
  text: string;
  at: string; // "src/card.ts:156" or "src/card.ts:156-161"
  yes?: ChartNode[];
  no?: ChartNode[];
  body?: ChartNode[];
  bad?: boolean; // an end that's an error or a refusal
  fn?: string; // a function on the flow this box opens
  detail?: ChartNode[]; // the steps inside this box: its own small chart, opened by clicking it
}
export interface Chart {
  summary?: string; // what the entry does, in one sentence: the chart's start box
  steps: ChartNode[];
  hidden?: { what: string; at: string }[];
}

interface FnFacts {
  path: string;
  start: number;
  end: number;
  decisions: string[]; // its own if/switch lines, not its callees'
  exits: string[]; // its own return/throw lines
}
interface Facts {
  hash: string;
  fns: FnFacts[];
  flow: E2E;
  ranges: { path: string; start: number; end: number; fid?: string }[];
  decisions: Set<string>; // "path:line" of if/switch
  loops: Set<string>;
  jumps: Set<string>; // continue/break lines
  called: Set<string>; // every function the flow calls, opened or not (a box's fn may name any of them)
  exits: Set<string>; // return/throw
  rootDecisions: string[];
  rootExits: string[];
  rootEnd: string;
}

/**
 * An entry point's key: `entry:<app>:<label>`, or `entry:<app>:<label> @ <path>` when two entries of the app share
 * a label (a `GET /` for items and another for users).
 */
export function chartKey(db: DB, app: string, label: string, path: string): string {
  const n = (db.prepare("SELECT COUNT(DISTINCT path) AS n FROM entries WHERE app = ? AND label = ?").get(app, label) as { n: number }).n;
  return n > 1 ? `entry:${app}:${label} @ ${path}` : `entry:${app}:${label}`;
}

function startOf(db: DB, target: string): FlowStart | null {
  const m = /^entry:([^:]*):(.+?)(?: @ (.+))?$/.exec(target);
  if (!m) return null;
  const r = (m[3]
    ? db.prepare("SELECT * FROM entries WHERE app = ? AND label = ? AND path = ? ORDER BY line LIMIT 1").get(m[1], m[2], m[3])
    : db.prepare("SELECT * FROM entries WHERE app = ? AND label = ? ORDER BY path, line LIMIT 1").get(m[1], m[2])) as any;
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
  const f: Facts = { hash: "", fns: [], flow, ranges: [], decisions: new Set(), loops: new Set(), jumps: new Set(), called: new Set(), exits: new Set(), rootDecisions: [], rootExits: [], rootEnd: `${flow.root.path}:${flow.root.end}` };
  const h = createHash("sha1");
  const seen = new Set<string>();
  const visit = (x: Expanded, root: boolean) => {
    const key = `${x.path}:${x.start}`;
    if (seen.has(key)) return;
    seen.add(key);
    f.ranges.push({ path: x.path, start: x.start, end: x.end, fid: x.fid });
    const own: FnFacts = { path: x.path, start: x.start, end: x.end, decisions: [], exits: [] };
    f.fns.push(own);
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
        if (s.k === "if" || s.k === "switch") (f.decisions.add(at), own.decisions.push(at), root && f.rootDecisions.push(at));
        if (s.k === "loop") f.loops.add(at);
        if (s.k === "jump") f.jumps.add(at);
        if (s.k === "return" || s.k === "throw") (f.exits.add(at), own.exits.push(at), root && f.rootExits.push(at));
        for (const t of (s as any).targets ?? []) {
          if (t.fid) f.called.add(t.fid);
          if (t.flow) visit(t.flow as Expanded, false);
        }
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

export const LIMITS = { perLevel: 7, text: 60, total: 80 };

/**
 * Problems with a chart for these facts; empty when it can be stored.
 *
 * Readable: at most 7 boxes on any level (a box's yes/no/loop branches count on its level; its `detail` is a
 * level of its own), each label under 60 characters. Complete: every function the chart goes into (cites a
 * line of) has all its decisions drawn as decisions and all its exits drawn as ends, at some level, or listed
 * in `hidden`. A step summarising a range doesn't count as drawing the decisions inside it.
 */
export function checkChart(chart: Chart, f: Facts): string[] {
  const errors: string[] = [];
  const drawnDecisions: [string, number, number][] = [];
  const drawnEnds: [string, number, number][] = [];
  const touched: [string, number, number][] = [];
  const hiddenAt: [string, number, number][] = [];
  let total = 0;
  const fids = new Set([...f.ranges.map((r) => r.fid).filter(Boolean), ...f.called]);
  const inFlow = (path: string, a: number, b: number) => f.ranges.some((r) => r.path === path && a >= r.start && b <= r.end);
  const range = (c: [string, number, number]) => Array.from({ length: c[2] - c[1] + 1 }, (_, k) => `${c[0]}:${c[1] + k}`);
  const parse = (at: string, what: string): [string, number, number] | null => {
    const m = AT.exec(at ?? "");
    if (!m) return (errors.push(`${what}: "at" must be path:line or path:start-end, got ${JSON.stringify(at)}`), null);
    const a = Number(m[2]);
    const b = m[3] ? Number(m[3]) : a;
    if (b < a || !inFlow(m[1], a, b)) return (errors.push(`${what}: ${at} isn't inside a function on this flow`), null);
    return [m[1], a, b];
  };
  // boxes on one level: the list, plus the branches of its decisions and loops (not their detail)
  const levelSize = (nodes: ChartNode[] | undefined): number =>
    (nodes ?? []).reduce((n, x) => n + 1 + (x?.k === "decision" ? levelSize(x.yes) + levelSize(x.no) : x?.k === "loop" ? levelSize(x.body) : 0), 0);
  const level = (nodes: ChartNode[] | undefined, where: string) => {
    const size = levelSize(nodes);
    if (size > LIMITS.perLevel) errors.push(`${where}: ${size} boxes on one level; keep it to ${LIMITS.perLevel} and move the rest into a box's "detail"`);
    walk(nodes, where);
  };
  const walk = (nodes: ChartNode[] | undefined, where: string) => {
    if (!Array.isArray(nodes)) return;
    nodes.forEach((n, i) => {
      const what = `${where}[${i}] "${String(n?.text ?? "").slice(0, 40)}"`;
      total++;
      if (!n || !["step", "decision", "loop", "end", "next"].includes(n.k)) return void errors.push(`${what}: k must be step, decision, loop, end or next`);
      if (!n.text?.trim()) errors.push(`${what}: text is empty`);
      else if (n.text.length > LIMITS.text) errors.push(`${what}: ${n.text.length} characters; keep labels under ${LIMITS.text}`);
      const c = parse(n.at, what);
      if (c) {
        touched.push(c);
        const lines = range(c);
        if (n.k === "decision") {
          if (!lines.some((l) => f.decisions.has(l))) errors.push(`${what}: a decision cites an if or switch (none at ${n.at})`);
          if (!n.yes?.length) errors.push(`${what}: say what happens when the answer is yes ("Skip it", "Stop: …"); phrase the question so yes has a consequence`);
          drawnDecisions.push(c);
        }
        if (n.k === "loop" && !lines.some((l) => f.loops.has(l))) errors.push(`${what}: a loop cites a loop (none at ${n.at})`);
        if (n.k === "next" && !lines.some((l) => f.jumps.has(l))) errors.push(`${what}: "next" cites a continue or break (none at ${n.at})`);
        if (n.k === "end") {
          if (!lines.some((l) => f.exits.has(l)) && !lines.includes(f.rootEnd)) errors.push(`${what}: an end cites a return or throw, or the entry's last line (none at ${n.at})`);
          drawnEnds.push(c);
        }
      }
      if (n.fn && !fids.has(n.fn)) errors.push(`${what}: fn ${n.fn} isn't a function this flow calls`);
      if (n.k === "decision") (walk(n.yes, `${where}[${i}].yes`), walk(n.no, `${where}[${i}].no`));
      if (n.k === "loop") walk(n.body, `${where}[${i}].body`);
      if (n.detail?.length) level(n.detail, `${where}[${i}].detail`);
    });
  };
  if (!Array.isArray(chart?.steps) || !chart.steps.length) return ["steps must be a non-empty list"];
  if (chart.summary !== undefined && (typeof chart.summary !== "string" || chart.summary.length > 160)) errors.push("summary: one sentence, under 160 characters");
  level(chart.steps, "steps");
  // The top level is the critical path: what happens when everything goes right, in order, ending in success.
  // Checks, loops, failures and skips are branches: they go in the detail of the step they belong to.
  chart.steps.forEach((n, i) => {
    const last = i === chart.steps.length - 1;
    if (last && !(n?.k === "end" && !n.bad)) errors.push(`steps: the top level ends in success: make its last box an end that isn't bad (got ${n?.k}${n?.bad ? ", bad" : ""})`);
    if (!last && n?.k !== "step") errors.push(`steps[${i}] "${String(n?.text ?? "").slice(0, 40)}": the top level is the critical path, steps only; put this ${n?.k} in the detail of the step it belongs to`);
  });
  if (total > LIMITS.total) errors.push(`${total} boxes in all; keep it under ${LIMITS.total}`);
  for (const [i, h] of (chart.hidden ?? []).entries()) {
    const c = parse(h?.at, `hidden[${i}] "${String(h?.what ?? "").slice(0, 40)}"`);
    if (c) hiddenAt.push(c);
    if (!h?.what?.trim()) errors.push(`hidden[${i}]: say what was hidden`);
  }
  // Complete: the entry's own code, and every function the chart goes into, shows all its branches.
  const within = (list: [string, number, number][], at: string) => {
    const i = at.lastIndexOf(":");
    const p = at.slice(0, i);
    const l = Number(at.slice(i + 1));
    return list.some(([cp, a, b]) => cp === p && l >= a && l <= b);
  };
  const entered = f.fns.filter((fn, i) => i === 0 || touched.some(([p, a, b]) => p === fn.path && a >= fn.start && b <= fn.end));
  const missing: string[] = [];
  for (const fn of entered) {
    for (const d of fn.decisions) if (!within(drawnDecisions, d) && !within(hiddenAt, d)) missing.push(`${d} (decision)`);
    for (const x of fn.exits) if (!within(drawnEnds, x) && !within(hiddenAt, x)) missing.push(`${x} (exit)`);
  }
  for (const m of [...new Set(missing)]) errors.push(`${m}: in a function this chart goes into, but not drawn (as a decision or an end) or listed in hidden`);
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
  const rows = (opts.app ? db.prepare("SELECT app, label, path FROM entries WHERE app = ?").all(opts.app) : db.prepare("SELECT app, label, path FROM entries").all()) as { app: string; label: string; path: string }[];
  const order = (l: string) => (/^(GET|POST|PUT|PATCH|DELETE|ANY) /.test(l) ? 0 : /^(command|tool|screen|cli) /.test(l) ? 1 : 2);
  const items: { kind: "chart"; target: string; outline: string }[] = [];
  let remaining = 0;
  const seen = new Set<string>();
  for (const r of rows.sort((a, b) => order(a.label) - order(b.label) || a.label.localeCompare(b.label))) {
    const target = chartKey(db, r.app, r.label, r.path);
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

// ---- the app's journey (inference kind "journey"): its critical path across entry points

export interface Journey {
  summary?: string;
  steps: { text: string; entry: string; path?: string }[];
}

/** What a journey for this app may name: its entry points, and a hash that changes when they do. */
export function journeyFacts(db: DB, target: string): { app: string; hash: string; entries: { label: string; path: string }[] } | null {
  const m = /^app:(.*)$/.exec(target);
  if (!m) return null;
  const entries = db.prepare("SELECT label, path FROM entries WHERE app = ? ORDER BY label, path").all(m[1]) as { label: string; path: string }[];
  if (!entries.length) return null;
  const hash = createHash("sha1").update(entries.map((e) => `${e.label}\t${e.path}`).join("\n")).digest("hex").slice(0, 16);
  return { app: m[1], hash, entries };
}

export function checkJourney(j: Journey, f: NonNullable<ReturnType<typeof journeyFacts>>): string[] {
  const errors: string[] = [];
  if (!Array.isArray(j?.steps) || j.steps.length < 2) return ["steps: name at least 2 entry points, in the order a user or the code goes through them"];
  if (j.steps.length > LIMITS.perLevel) errors.push(`steps: ${j.steps.length}; the critical path is at most ${LIMITS.perLevel} entry points`);
  if (j.summary !== undefined && (typeof j.summary !== "string" || j.summary.length > 160)) errors.push("summary: one sentence, under 160 characters");
  j.steps.forEach((s, i) => {
    const what = `steps[${i}] "${String(s?.text ?? "").slice(0, 40)}"`;
    if (!s?.text?.trim()) errors.push(`${what}: text is empty`);
    else if (s.text.length > LIMITS.text) errors.push(`${what}: keep labels under ${LIMITS.text} characters`);
    const hits = f.entries.filter((e) => e.label === s?.entry && (!s.path || e.path === s.path));
    if (!hits.length) errors.push(`${what}: no entry point "${s?.entry}"${s?.path ? ` in ${s.path}` : ""} in app ${f.app}`);
    else if (new Set(hits.map((h) => h.path)).size > 1) errors.push(`${what}: "${s.entry}" is in ${hits.map((h) => h.path).join(" and ")}; add "path" to say which`);
  });
  return errors;
}

// ---- what a chart depends on (so it stays valid as long as the code it draws does)

/** A function (or the entry's own block) a chart draws: the root, and every function it cites a line in. */
export interface ChartDep {
  fid?: string;
  path: string;
  start: number;
  end: number;
  root?: boolean;
}

/** The entry's own code, plus the functions a chart goes into. Closed boxes (an `fn` cited only at its call) aren't. */
export function chartDeps(chart: Chart, f: Facts): ChartDep[] {
  const cited: [string, number, number][] = [];
  const walk = (nodes: ChartNode[] | undefined) => {
    for (const n of nodes ?? []) {
      const m = AT.exec(n.at ?? "");
      if (m) cited.push([m[1], Number(m[2]), Number(m[3] ?? m[2])]);
      for (const k of ["yes", "no", "body", "detail"] as const) walk(n[k]);
    }
  };
  walk(chart.steps);
  return f.fns
    .map((fn, i) => ({ fn, i, r: f.ranges.find((r) => r.path === fn.path && r.start === fn.start) }))
    .filter(({ fn, i }) => i === 0 || cited.some(([p, a, b]) => p === fn.path && a >= fn.start && b <= fn.end))
    .map(({ fn, i, r }) => ({ ...(r?.fid ? { fid: r.fid } : {}), path: fn.path, start: fn.start, end: fn.end, ...(i === 0 ? { root: true } : {}) }));
}

/** The deps as they are now: a function by its id (it may have moved), the root by the entry's current span. */
function resolveDeps(repo: string, db: DB, target: string, deps: ChartDep[]): { dep: ChartDep; now: ChartDep; content: string }[] | null {
  const out: { dep: ChartDep; now: ChartDep; content: string }[] = [];
  for (const d of deps) {
    if (d.fid) {
      const r = db.prepare("SELECT path, start, end, body_hash FROM functions WHERE id = ?").get(d.fid) as { path: string; start: number; end: number; body_hash: string } | undefined;
      if (!r) return null; // gone or renamed: the chart is stale
      out.push({ dep: d, now: { fid: d.fid, path: r.path, start: r.start, end: r.end, root: d.root }, content: r.body_hash });
    } else {
      const s = startOf(db, target);
      if (!s?.span) return null;
      let text = "";
      try {
        text = readFileSync(join(repo, s.path), "utf8").split("\n").slice(s.span[0] - 1, s.span[1]).join("\n");
      } catch {
        return null;
      }
      out.push({ dep: d, now: { path: s.path, start: s.span[0], end: s.span[1], root: true }, content: text });
    }
  }
  return out;
}

export function depsHash(contents: string[]): string {
  const h = createHash("sha1");
  for (const c of contents) h.update(c).update("\0");
  return h.digest("hex").slice(0, 16);
}

/** The hash a chart is stored under, for deps as they are right now; null if one of them is gone. */
export function chartHashNow(repo: string, db: DB, target: string, deps: ChartDep[]): string | null {
  const r = resolveDeps(repo, db, target, deps);
  return r ? depsHash(r.map((x) => x.content)) : null;
}

/**
 * The newest stored chart for an entry that's still valid: every function it draws has the same code as when it
 * was drawn. Its line references move with those functions (code added above them doesn't invalidate it).
 */
export function currentChart(repo: string, db: DB, target: string, version: string): { text: string; model: string } | null {
  const rows = db
    .prepare("SELECT text, model, citations, content_hash FROM inferences WHERE kind = 'chart' AND target = ? AND prompt_version = ? ORDER BY created_at DESC, id DESC LIMIT 5")
    .all(target, version) as { text: string; model: string; citations: string; content_hash: string }[];
  for (const row of rows) {
    let deps: ChartDep[] = [];
    try {
      deps = JSON.parse(row.citations);
    } catch {}
    if (!deps.length) {
      // drawn before charts recorded what they draw: fall back to the whole flow's hash, as it was stored then
      const f = chartFacts(repo, db, target);
      if (f && f.hash === row.content_hash) return { text: row.text, model: row.model };
      continue;
    }
    const now = resolveDeps(repo, db, target, deps);
    if (!now || depsHash(now.map((x) => x.content)) !== row.content_hash) continue;
    const chart = parseChart(row.text);
    if (!chart) continue;
    const shift = (at: string) => {
      const m = AT.exec(at ?? "");
      if (!m) return at;
      const a = Number(m[2]);
      const b = Number(m[3] ?? m[2]);
      const d = now.find((x) => x.dep.path === m[1] && a >= x.dep.start && b <= x.dep.end);
      if (!d) return at;
      const delta = d.now.start - d.dep.start;
      return `${d.now.path}:${a + delta}${m[3] ? `-${b + delta}` : ""}`;
    };
    const walk = (nodes: ChartNode[] | undefined) => {
      for (const n of nodes ?? []) {
        n.at = shift(n.at);
        for (const k of ["yes", "no", "body", "detail"] as const) walk(n[k]);
      }
    };
    walk(chart.steps);
    for (const h of chart.hidden ?? []) h.at = shift(h.at);
    return { text: JSON.stringify(chart), model: row.model };
  }
  return null;
}
