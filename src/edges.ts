/**
 * Edge-case checks (Stage 4). Code only, no AI: each check walks a function's flow (flow.ts) path by path.
 *
 * Set but never unset (#42): state and resources a function sets and undoes on some paths but not on others.
 *   - booleans: `setLoading(true)` … `setLoading(false)`, `this.busy = true` … `this.busy = false`
 *   - pairs on one receiver: acquire/release, lock/unlock, begin/commit|rollback,
 *     addEventListener/removeEventListener (same event), setInterval/clearInterval
 *
 * A function that never undoes a value is a toggle by design (open() sets isOpen, close() clears it), so only
 * values the function itself undoes on at least one exit count. Then each exit is checked: an early return, an
 * explicit throw, the end, and, after an `await`, the awaited call failing (JS and Python), which skips straight
 * to the nearest catch or out of the function. `finally` runs on every exit that leaves its try.
 *
 * Findings are candidates: the undo can live in a caller or a callback the flow doesn't follow. A test decides.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flowOf, type Step } from "./flow.ts";
import { parseTree } from "./parse.ts";
import type { DB } from "./store.ts";

export interface Leak {
  fid: string;
  path: string;
  name: string;
  key: string; // what's left on: "loading", "this.busy", "lock.acquire"
  what: string; // in words
  setLine: number;
  exitLine: number;
  exit: "return" | "throw" | "end" | "await-fails";
  undoneAt: number[]; // lines where the function does undo it, on other paths
  path_: { line: number; took: string }[]; // decisions taken from the set to the exit
  others: number; // more leaking exits for the same value
}

interface Ev {
  key: string;
  open: boolean;
  what: string;
}

// ---- events on a line

const SETTER = /\b(set[A-Z]\w*)\(\s*(true|false|True|False)\s*\)/g;
// Fields only: a local boolean ends with the function, and `nullable=False` is a keyword argument.
const ASSIGN = /(?<![=!<>\w.])((?:this|self)\.[A-Za-z_]\w*|[A-Za-z_]\w*\.current)\s*=\s*(true|false|True|False)\b(?!\s*=)/g;
// Fields count only when named like temporary state: a flag that should be back by the time the work is done.
// Others (`connectionRejected`, `trailing_cr`) are a state machine that legitimately differs by path.
const TEMPORARY = /loading|busy|pending|in_?progress|running|submitting|saving|fetching|cancell?ing|processing|working|updating|refreshing|waiting|locked|sending|syncing|closing|starting|stopping/i;
const PAIRS: [RegExp, RegExp, string][] = [
  [/([\w.]+)\.acquire\(/g, /([\w.]+)\.release\(/g, "acquire"],
  [/([\w.]+)\.lock\(/g, /([\w.]+)\.unlock\(/g, "lock"],
  [/([\w.]+)\.(?:begin|beginTransaction|startTransaction)\(/g, /([\w.]+)\.(?:commit|rollback|abortTransaction|commitTransaction|end)\(/g, "transaction"],
  [/(?:\b([\w.]+)\.)?addEventListener\(\s*(['"][^'"]+['"])/g, /(?:\b([\w.]+)\.)?removeEventListener\(\s*(['"][^'"]+['"])/g, "listener"],
  [/()\bsetInterval\(/g, /()\bclearInterval\(/g, "interval"],
];

export function eventsOf(line: string): Ev[] {
  const code = line.replace(/\/\/.*$|#(?![^'"]*['"]).*$/, "");
  const out: { at: number; ev: Ev }[] = [];
  for (const m of code.matchAll(SETTER)) {
    const v = /true/i.test(m[2]);
    const name = m[1].slice(3);
    out.push({ at: m.index!, ev: { key: `${m[1]}`, open: v, what: `${name.charAt(0).toLowerCase()}${name.slice(1)} is left ${v ? "on" : "off"}` } });
  }
  for (const m of code.matchAll(ASSIGN)) {
    if (/\b(const|let|var)\s*$/.test(code.slice(0, m.index))) continue; // a declaration, not a change of state
    const parts = m[1].split(".");
    if (!TEMPORARY.test(parts.at(-1) === "current" ? parts.at(-2)! : parts.at(-1)!)) continue;
    const v = /true/i.test(m[2]);
    out.push({ at: m.index!, ev: { key: m[1], open: v, what: `${m[1]} is left ${v ? "true" : "false"}` } });
  }
  for (const [o, c, kind] of PAIRS) {
    for (const m of code.matchAll(o)) out.push({ at: m.index!, ev: { key: `${kind}:${m[1] ?? ""}${m[2] ?? ""}`, open: true, what: `${kind === "listener" ? `the ${m[2]} listener` : `${m[1] || kind}`} is never ${kind === "listener" ? "removed" : kind === "interval" ? "cleared" : kind === "transaction" ? "committed or rolled back" : "released"}` } });
    for (const m of code.matchAll(c)) out.push({ at: m.index!, ev: { key: `${kind}:${m[1] ?? ""}${m[2] ?? ""}`, open: false, what: "" } });
  }
  return out.sort((a, b) => a.at - b.at).map((x) => x.ev);
}

// ---- walking paths

interface State {
  open: Map<string, { line: number; what: string; val: boolean }>; // value currently "set" (true) away from its resting value
  path: { line: number; took: string }[];
}
interface Exit {
  line: number;
  kind: Leak["exit"];
  state: State;
}
const copy = (s: State): State => ({ open: new Map(s.open), path: [...s.path] });
const merge = (a: State | null, b: State | null): State | null => {
  if (!a) return b;
  if (!b) return a;
  const m = copy(a);
  for (const [k, v] of b.open) if (!m.open.has(k)) m.open.set(k, v);
  return m;
};

interface Ctx {
  lines: string[];
  skip: Set<number>; // lines inside nested functions: they run later, or elsewhere
  lang: string;
  undone: Map<string, number[]>; // key → lines where it's undone
  resting: Map<string, boolean>; // key → its value before the function sets it (the first value it's set to is the "on" value)
  exits: Exit[];
  tries: { throws: State[] }[]; // innermost last
  budget: number;
}

function apply(ctx: Ctx, st: State, lineNo: number, opts: { awaitExits: boolean }) {
  if (ctx.skip.has(lineNo)) return;
  const text = ctx.lines[lineNo - 1] ?? "";
  for (const ev of eventsOf(text)) {
    // the first value a key is set to is the "on" value; setting it back is the undo
    if (!ctx.resting.has(ev.key)) ctx.resting.set(ev.key, !ev.open);
    const on = ev.open !== ctx.resting.get(ev.key);
    if (on) st.open.set(ev.key, { line: lineNo, what: ev.what || `${ev.key} is left set`, val: ev.open });
    else if (st.open.has(ev.key)) {
      // an undo counts only when it closes a set on the same path: set … undo is a bracket the function means to close
      st.open.delete(ev.key);
      ctx.undone.set(ev.key, [...(ctx.undone.get(ev.key) ?? []), lineNo]);
    }
  }
  // an awaited call can fail: control jumps to the nearest catch, or out of the function
  if (opts.awaitExits && st.open.size && /\bawait\b/.test(text)) throwFrom(ctx, st, lineNo, "await-fails");
}

function throwFrom(ctx: Ctx, st: State, line: number, kind: Leak["exit"]) {
  const t = ctx.tries.at(-1);
  if (t) t.throws.push(copy(st));
  else ctx.exits.push({ line, kind, state: copy(st) });
}

function walk(ctx: Ctx, steps: Step[], st: State | null): State | null {
  for (const s of steps) {
    if (!st) return null; // unreachable after an exit
    if (--ctx.budget < 0) return st;
    switch (s.k) {
      case "do":
        for (const l of s.lines) apply(ctx, st, l, { awaitExits: true });
        break;
      case "defines":
        break;
      case "return":
        apply(ctx, st, s.line, { awaitExits: true });
        ctx.exits.push({ line: s.line, kind: "return", state: copy(st) });
        return null;
      case "throw":
        throwFrom(ctx, st, s.line, "throw");
        return null;
      case "jump":
        return st; // break/continue: approximate as falling through
      case "if": {
        apply(ctx, st, s.line, { awaitExits: true });
        const yes = copy(st);
        yes.path.push({ line: s.line, took: `if ${s.cond}` });
        const no = copy(st);
        no.path.push({ line: s.line, took: `not (${s.cond})` });
        st = merge(walk(ctx, s.then, yes), walk(ctx, s.else ?? [], no));
        break;
      }
      case "switch": {
        let out: State | null = null;
        for (const c of s.cases) {
          const b = copy(st);
          b.path.push({ line: s.line, took: `case ${c.label}` });
          out = merge(out, walk(ctx, c.body, b));
        }
        if (!s.cases.some((c) => c.label === "default")) out = merge(out, st);
        st = out;
        break;
      }
      case "loop": {
        const once = walk(ctx, s.body, copy(st));
        st = merge(st, once);
        break;
      }
      case "returnsFn":
        break; // the returned function runs later: its own flow
      case "try": {
        const frame = { throws: [] as State[] };
        ctx.tries.push(frame);
        const mark = ctx.exits.length;
        let after = walk(ctx, s.body, copy(st));
        ctx.tries.pop();
        if (s.catch) {
          let caught: State | null = null;
          for (const t of frame.throws) caught = merge(caught, t);
          if (caught) {
            caught.path.push({ line: s.catch.body[0]?.line ?? s.line, took: "the call failed" });
            after = merge(after, walk(ctx, s.catch.body, caught));
          }
        } else for (const t of frame.throws) throwFrom(ctx, t, s.line, "await-fails");
        if (s.finally) {
          // finally runs on every way out of the try: exits recorded inside it, and the fall-through
          for (const e of ctx.exits.slice(mark)) walk(ctx, s.finally, e.state);
          if (after) after = walk(ctx, s.finally, after);
        }
        st = after;
        break;
      }
    }
  }
  return st;
}

const FN_TYPES = new Set(["arrow_function", "function_expression", "function", "function_declaration", "generator_function", "generator_function_declaration", "method_definition", "function_definition", "lambda"]);

/** Lines inside functions nested in this one (after their first line): they run later, or elsewhere. */
function nestedLines(path: string, source: string, start: number, end: number): Set<number> {
  const out = new Set<number>();
  let tree;
  try {
    tree = parseTree(path, source);
  } catch {
    return out;
  }
  const self = { done: false };
  const walk = (n: any, depth: number) => {
    const s = n.startPosition.row + 1;
    const e = n.endPosition.row + 1;
    if (e < start || s > end) return;
    // the function itself starts at its first line (or just after its decorators); anything else is nested
    if (FN_TYPES.has(n.type) && s <= start && e >= end) self.done = true;
    if (FN_TYPES.has(n.type) && !(s <= start && e >= end) && !(s >= start && s <= start + 3 && !self.done && (self.done = true))) {
      for (let l = s + 1; l <= e; l++) out.add(l);
      return;
    }
    for (const c of n.namedChildren) if (c) walk(c, depth + 1);
  };
  if (!tree) return out;
  walk(tree.rootNode, 0);
  tree.delete?.();
  return out;
}

/** Leaks in one function's flow. */
export function leaksOf(path: string, source: string, fn: { id: string; name: string; start: number; end: number }): Leak[] {
  const flow = flowOf(path, source, fn.name, fn.start, fn.end);
  if (!flow) return [];
  const ctx: Ctx = { lines: source.split("\n"), skip: nestedLines(path, source, fn.start, fn.end), lang: path, undone: new Map(), resting: new Map(), exits: [], tries: [], budget: 4000 };
  const end = walk(ctx, flow.steps, { open: new Map(), path: [] });
  if (end) ctx.exits.push({ line: fn.end, kind: "end", state: end });
  const byKey = new Map<string, Leak>();
  for (const e of ctx.exits) {
    for (const [key, o] of e.state.open) {
      const undone = ctx.undone.get(key);
      if (!undone?.length) continue; // never undone here: a toggle, not a leak
      const prev = byKey.get(key);
      if (prev) {
        prev.others++;
        continue;
      }
      byKey.set(key, {
        fid: fn.id, path, name: fn.name, key, what: o.what, setLine: o.line, exitLine: e.line, exit: e.kind,
        undoneAt: [...new Set(undone)].sort((a, b) => a - b), path_: e.state.path.filter((p) => p.line >= o.line), others: 0,
      });
    }
  }
  return [...byKey.values()];
}

/** Every function in the index, or under a path prefix. */
export function leaks(repo: string, db: DB, prefix = ""): Leak[] {
  const rows = db
    .prepare("SELECT id, path, name, start, end FROM functions WHERE (path = ? OR path LIKE ? || '%') AND path NOT IN (SELECT path FROM files WHERE is_test = 1) ORDER BY path, start")
    .all(prefix, prefix) as { id: string; path: string; name: string; start: number; end: number }[];
  const files = new Map<string, string | null>();
  const out: Leak[] = [];
  for (const r of rows) {
    if (!files.has(r.path)) {
      try {
        files.set(r.path, readFileSync(join(repo, r.path), "utf8"));
      } catch {
        files.set(r.path, null);
      }
    }
    const src = files.get(r.path);
    if (!src) continue;
    // nested functions are walked on their own; skip text that can't hold a pair
    const body = src.split("\n").slice(r.start - 1, r.end).join("\n");
    if (!/set[A-Z]\w*\(\s*(true|false)|=\s*(true|false|True|False)\b|acquire\(|\.lock\(|begin|Transaction\(|addEventListener|setInterval/.test(body)) continue;
    out.push(...leaksOf(r.path, src, r));
  }
  return out;
}

const EXIT_WORDS: Record<Leak["exit"], string> = {
  return: "returns early",
  throw: "throws",
  end: "reaches the end",
  "await-fails": "an awaited call fails",
};

export function renderLeaks(ls: Leak[], limit = 30): string {
  if (!ls.length) return "No state left set: every value a function undoes is undone on all its paths.";
  const out = [`${ls.length} value${ls.length === 1 ? "" : "s"} left set on some path (candidates: a test decides):`, ""];
  for (const l of ls.slice(0, limit)) {
    out.push(`  ${l.name}()  ${l.path}:${l.setLine}`);
    out.push(`    ${l.what} when it ${EXIT_WORDS[l.exit]} (line ${l.exitLine})${l.others ? ` and ${l.others} more way${l.others === 1 ? "" : "s"} out` : ""}`);
    out.push(`    set at ${l.setLine}, undone at ${l.undoneAt.join(", ")} on other paths${l.path_.length ? `; path: ${l.path_.map((p) => `${p.took} (${p.line})`).join(" → ")}` : ""}`);
  }
  if (ls.length > limit) out.push(`  … ${ls.length - limit} more (--limit)`);
  return out.join("\n");
}
