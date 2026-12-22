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
import { sharedTree } from "./parse.ts";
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
    // like fields: only temporary states (loading, submitting, busy…); setIsError/setIsOpen describe the UI
    if (!TEMPORARY.test(name)) continue;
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
  inCatch: number; // inside a catch block: its awaits failing is a failure while handling one, not a new path
  undoneInCatch: Map<string, number>; // how many of a key's undos happen inside a catch
  undoneOutside: Map<string, number>;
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
      const where = ctx.inCatch ? ctx.undoneInCatch : ctx.undoneOutside;
      where.set(ev.key, (where.get(ev.key) ?? 0) + 1);
    }
  }
  // an awaited call can fail: control jumps to the nearest catch, or out of the function
  if (opts.awaitExits && !ctx.inCatch && st.open.size && /\bawait\b/.test(text) && awaitCanThrow(ctx.lines, lineNo)) throwFrom(ctx, st, lineNo, "await-fails");
}

// calls that resolve instead of rejecting: TanStack Query's refetch and cache calls (unless throwOnError)
const RESOLVES = /^(refetch\w*|invalidateQueries|refetchQueries|resetQueries|cancelQueries|prefetchQuery|setQueryData)$/;

/**
 * Whether the awaited statement on this line can throw. Not when it reports failure in its result
 * (`const { data, error } = await supabase…`: the call returns the error), not Promise.allSettled, and not when
 * everything it awaits resolves regardless (refetch()).
 */
export function awaitCanThrow(lines: string[], lineNo: number): boolean {
  // the statement: this line, and the next ones until its brackets close
  let stmt = "";
  let depth = 0;
  for (let i = lineNo - 1; i < Math.min(lines.length, lineNo + 15); i++) {
    stmt += lines[i] + "\n";
    for (const ch of lines[i]) depth += "([{".includes(ch) ? 1 : ")]}".includes(ch) ? -1 : 0;
    if (depth <= 0 && i >= lineNo - 1) break;
  }
  if (/\{[^}]*\berror\b[^}]*\}\s*=\s*await\b/.test(stmt)) return false;
  if (/\bawait\s+Promise\.allSettled\b/.test(stmt)) return false;
  // supabase-js resolves with { data, error } instead of throwing, network failures included
  if (/\bawait\s+supabase\s*\./.test(stmt)) return false;
  const awaited = stmt.slice(stmt.search(/\bawait\b/) + 5);
  const calls = [...awaited.matchAll(/([\w$.]+)\s*\(/g)].map((m) => m[1].split(".").pop()!).filter((c) => !/^(Promise|all|race|any)$/.test(c));
  return !(calls.length > 0 && calls.every((c) => RESOLVES.test(c)));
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
            ctx.inCatch++;
            after = merge(after, walk(ctx, s.catch.body, caught));
            ctx.inCatch--;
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

const FN_TYPES = new Set(["arrow_function", "function_expression", "function", "function_declaration", "generator_function", "generator_function_declaration", "method_definition", "function_definition", "lambda", "init_declaration", "secondary_constructor", "anonymous_initializer", "lambda_literal"]);

/** Lines inside functions nested in this one (after their first line): they run later, or elsewhere. */
function nestedLines(path: string, source: string, start: number, end: number): Set<number> {
  const out = new Set<number>();
  let tree;
  try {
    tree = sharedTree(path, source);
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
  return out;
}

/** Leaks in one function's flow. */
export function leaksOf(path: string, source: string, fn: { id: string; name: string; start: number; end: number }): Leak[] {
  const flow = flowOf(path, source, fn.name, fn.start, fn.end);
  if (!flow) return [];
  const ctx: Ctx = { lines: source.split("\n"), skip: nestedLines(path, source, fn.start, fn.end), lang: path, undone: new Map(), resting: new Map(), exits: [], tries: [], budget: 4000, inCatch: 0, undoneInCatch: new Map(), undoneOutside: new Map() };
  const end = walk(ctx, flow.steps, { open: new Map(), path: [] });
  if (end) ctx.exits.push({ line: fn.end, kind: "end", state: end });
  const byKey = new Map<string, Leak>();
  for (const e of ctx.exits) {
    for (const [key, o] of e.state.open) {
      const undone = ctx.undone.get(key);
      if (!undone?.length) continue; // never undone here: a toggle, not a leak
      // Undone only when something failed: on success it's left on deliberately (the page navigates away, a
      // "submitting" state that should stay). The bug is the other way round: undone on success, not on failure.
      if (e.kind === "end" && !ctx.undoneOutside.get(key)) continue;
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

// ---- check-then-act races (#44)

export interface Race {
  fid: string;
  path: string;
  name: string;
  readLine: number;
  read: string; // the call that reads
  checkLine: number;
  check: string; // the condition on what was read
  writeLine: number;
  write: string; // the call that writes
  kind: "duplicate" | "lost-update" | "double-transition"; // created twice; a change lost; a status change made twice
}

const READ_CALL = /^(get|find|fetch|select|exists|count|lookup|query|load|read|retrieve|first|one|scalar|search|check)|_by_|By[A-Z]/;
const CREATE_CALL = /^(create|insert|add|save|register|signup|sign_up|put|enqueue|reserve|claim|book|redeem)(?![a-z])/;
const UPDATE_CALL = /^(update|increment|decrement|incr|decr|deduct|debit|credit|withdraw|deposit|consume|spend)(?![a-z])/;
// Races need shared state: storage reached through something that looks like a database, cache or API client.
// In-memory maps and arrays in one process don't race like this.
const STORAGE = /^(session|db|database|conn|connection|cursor|repo|repository|crud|prisma|knex|sequelize|mongoose|collection|table|redis|supabase|firestore|dynamo|dynamodb|objects|orm|storage|bucket|tx|trx|em|entityManager|manager|dao|store|kv|api|client|sql)$|Repo(sitory)?$|Dao$|Store$|Client$|Collection$|Model$/;
const viaStorage = (call: string) => {
  const parts = call.split(".");
  const recv = parts.slice(0, -1);
  if (recv.some((p) => STORAGE.test(p) || /^[A-Z]\w*$/.test(p) && parts.includes("objects"))) return true;
  return /_by_|By[A-Z]/.test(parts.at(-1)!) && recv.length > 0; // crud.get_user_by_email, users.findByEmail
};
// Protection: the database or a lock makes the check and the write one step.
// A transaction alone isn't one: at the default isolation two can both read the old value. Locks and upserts are.
const PROTECTED = /select_for_update|with_for_update|for\s+update|on_conflict|on\s+conflict|upsert|get_or_create|update_or_create|findOneAndUpdate|findOrCreate|\$inc\b|insert\s+or\s+ignore|if\s+not\s+exists|\.lock\(|\block[A-Z]\w*\(|acquire\(|mutex|serializable|advisory_lock|redlock|setnx|SET\s+NX|F\(\s*['"]/i;
const STOP = new Set(["get", "find", "by", "session", "db", "self", "this", "crud", "create", "add", "insert", "save", "await", "return", "const", "let", "var", "new", "in", "the", "of", "id", "data", "repo", "repository", "service", "client", "prisma", "model", "models", "objects", "query", "first", "one", "exec", "select", "where", "update", "set"]);
const tokens = (s: string) => new Set(s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2 && !STOP.has(t)).map((t) => t.replace(/s$/, "")));

function exitsAtEnd(steps: Step[]): boolean {
  const last = steps.at(-1);
  if (!last) return false;
  if (last.k === "return" || last.k === "throw") return true;
  if (last.k === "if") return !!last.else && exitsAtEnd(last.then) && exitsAtEnd(last.else);
  return false;
}

/** `prisma.emailDomain.findUnique` / `tx.user.create` → "emailDomain" / "user": the table an ORM call touches. */
const modelOf = (call: string): string | null => {
  const parts = call.split(".");
  return parts.length >= 3 && /^(prisma|tx|db|trx|client|ctx)$/.test(parts[0]) ? parts.at(-2)! : null;
};

/** Check-then-act in one function: read into a variable, a guard on it that exits, then a write of the same thing. */
export function racesOf(path: string, source: string, fn: { id: string; name: string; start: number; end: number }): Race[] {
  const lines = source.split("\n");
  const body = lines.slice(fn.start - 1, fn.end).join("\n");
  if (PROTECTED.test(body)) return [];
  const flow = flowOf(path, source, fn.name, fn.start, fn.end);
  if (!flow) return [];
  const skip = nestedLines(path, source, fn.start, fn.end);
  type Env = { reads: Map<string, { line: number; call: string }>; guards: Map<string, { line: number; cond: string; on: "exists" | "missing" | "state" }> };
  const out: Race[] = [];
  const text = (l: number) => (skip.has(l) ? "" : (lines[l - 1] ?? "").replace(/\/\/.*$|#(?![^'"]*['"]).*$/, ""));
  const onLine = (env: Env, l: number) => {
    const t = text(l);
    if (!t.trim()) return;
    // a read into a variable: `user = crud.get_user_by_email(...)`, `const item = await db.item.findFirst(...)`
    const a = /^\s*(?:(?:const|let|var)\s+)?([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*(?:await\s+)?([\w.]+)\s*\(/.exec(t);
    if (a) {
      const last = a[2].split(".").at(-1)!;
      const storage = viaStorage(a[2]) || /\bselect\(.*\)|\.objects\.|findFirst|findUnique|findOne\(/.test(t);
      if (storage && (READ_CALL.test(last) || /\bselect\(|\.first\(\)|\.one\(\)|\.exists\(\)|\.count\(\)|findFirst|findUnique|findOne/.test(t))) {
        if (!CREATE_CALL.test(last) && !UPDATE_CALL.test(last)) env.reads.set(a[1], { line: l, call: a[2] });
      }
    }
    if (out.length || !env.guards.size) return;
    // a write after a guard: a create of the same thing, or a change to what was read
    for (const [v, g] of env.guards) {
      const r = env.reads.get(v);
      if (!r) continue;
      const call = /(?:^|[^\w.])([\w.]+)\s*\(/g;
      for (const m of t.matchAll(call)) {
        const last = m[1].split(".").at(-1)!;
        if (!viaStorage(m[1])) continue;
        const args = t.slice(m.index! + m[0].length);
        const savesRead = new RegExp(`^\\s*${v}\\s*[,)]`).test(args); // session.add(item): saving what was read
        if (m[1] === r.call) continue;
        // the same table: by ORM model when both calls name one, else by shared words
        const rm = modelOf(r.call);
        const wm = modelOf(m[1]);
        const same = rm && wm ? rm === wm : [...tokens(`${r.call} ${v}`)].some((x) => tokens(`${m[1]} ${t}`).has(x));
        if (!same) continue;
        // Created twice: the check said "already exists? stop", then it creates the thing.
        const isCreate = CREATE_CALL.test(last) && !savesRead && g.on === "exists";
        // A status change made twice: the check looked at its state ("already signed?"), then it changes it.
        const isTransition = UPDATE_CALL.test(last) && g.on === "state" && new RegExp(`\\b${v}\\b`).test(t);
        if (!isCreate && !isTransition) continue;
        out.push({ fid: fn.id, path, name: fn.name, readLine: r.line, read: r.call, checkLine: g.line, check: g.cond, writeLine: l, write: m[1], kind: isCreate ? "duplicate" : "double-transition" });
        return;
      }
      // a state change made by assignment and saved later (Django): `order.status = X` … `order.save()`
      if (g.on === "state" && new RegExp(`\\b${v}\\.\\w+\\s*=(?!=)`).test(t) && new RegExp(`\\b${v}\\.save\\(`).test(body)) {
        out.push({ fid: fn.id, path, name: fn.name, readLine: r.line, read: r.call, checkLine: g.line, check: g.cond, writeLine: l, write: `${v}.… = then ${v}.save`, kind: "double-transition" });
        return;
      }
      // in-place change of what was read: `item.stock -= qty`, `account.balance = account.balance - x`
      if (new RegExp(`\\b${v}\\.[\\w.]+\\s*[-+*]=`).test(t)) {
        out.push({ fid: fn.id, path, name: fn.name, readLine: r.line, read: r.call, checkLine: g.line, check: g.cond, writeLine: l, write: `${v}.… ${/[-+*]=/.exec(t)![0]}`, kind: "lost-update" });
        return;
      }
    }
  };
  const walkR = (steps: Step[], env: Env): void => {
    for (const s of steps) {
      if (out.length) return;
      if (s.k === "do") for (const l of s.lines) onLine(env, l);
      else if (s.k === "return" || s.k === "throw") onLine(env, s.line);
      else if (s.k === "if") {
        const mentioned = [...env.reads.keys()].filter((v) => new RegExp(`\\b${v}\\b`).test(s.cond));
        const thenExits = exitsAtEnd(s.then);
        const elseExits = exitsAtEnd(s.else ?? []);
        if (mentioned.length && (thenExits || elseExits)) {
          for (const v of mentioned) {
            // what the check is about: the thing existing, missing, or one of its fields (its state)
            const c = s.cond.replace(/\s+/g, " ").trim();
            const negated = new RegExp(`^(!|not )\\s*${v}$|^${v} (===?|is) (null|undefined|None)$`).test(c);
            const bare = new RegExp(`^${v}$|^${v} (!==?|is not) (null|undefined|None)$|^Boolean\\(${v}\\)$`).test(c);
            // `if (user) throw` stops when it exists; `if (!user) throw` stops when it's missing (else-branches flip it)
            let on: "exists" | "missing" | "state" = "missing";
            if (new RegExp(`\\b${v}\\.[A-Za-z_]`).test(c)) on = "state";
            else if (bare) on = thenExits ? "exists" : "missing";
            else if (negated) on = thenExits ? "missing" : "exists";
            env.guards.set(v, { line: s.line, cond: s.cond, on });
          }
          // the arm that continues carries the guard; writes inside the exiting arm don't count
          walkR(thenExits ? (s.else ?? []) : s.then, env);
        } else {
          walkR(s.then, { reads: new Map(env.reads), guards: new Map(env.guards) });
          walkR(s.else ?? [], { reads: new Map(env.reads), guards: new Map(env.guards) });
        }
      } else if (s.k === "loop") walkR(s.body, env);
      else if (s.k === "switch") for (const c of s.cases) walkR(c.body, { reads: new Map(env.reads), guards: new Map(env.guards) });
      else if (s.k === "try") {
        walkR(s.body, env);
        if (s.catch) walkR(s.catch.body, { reads: new Map(env.reads), guards: new Map(env.guards) });
      }
    }
  };
  walkR(flow.steps, { reads: new Map(), guards: new Map() });
  return out;
}

/**
 * Whether every way into a function holds a lock: each call site sits in a function that locks (select_for_update,
 * a lock helper…) or is itself only reached that way, up to `depth` callers up. Saleor takes the checkout row
 * lock in complete_checkout_with_payment, two calls above the order it creates.
 */
function lockedByCallers(repo: string, db: DB, short: string, files: Map<string, string | null>, depth: number, seen = new Set<string>()): boolean {
  if (depth === 0 || seen.has(short)) return false;
  seen.add(short);
  const fnAt = db.prepare("SELECT id, name, short, start, end FROM functions WHERE path = ? AND start <= ? AND end >= ? ORDER BY end - start LIMIT 1");
  const read = (p: string) => {
    if (!files.has(p)) {
      try {
        files.set(p, readFileSync(join(repo, p), "utf8"));
      } catch {
        files.set(p, null);
      }
    }
    return files.get(p);
  };
  let sites = 0;
  const paths = (db.prepare("SELECT path FROM files WHERE is_test = 0").all() as { path: string }[]).map((r) => r.path);
  const call = new RegExp(`(?<![\\w.])(?:\\w+\\.)?${short}\\(`);
  for (const p of paths) {
    const src = read(p);
    if (!src || !src.includes(`${short}(`)) continue;
    const lines = src.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!call.test(lines[i]) || /^\s*(def|async def|function|export)\b/.test(lines[i])) continue;
      const fn = fnAt.get(p, i + 1, i + 1) as { short: string; start: number; end: number } | undefined;
      if (!fn) return false; // called from module level: no lock we can see
      sites++;
      const body = lines.slice(fn.start - 1, fn.end).join("\n");
      if (PROTECTED.test(body)) continue;
      if (!lockedByCallers(repo, db, fn.short, files, depth - 1, seen)) return false;
    }
  }
  return sites > 0;
}

export function races(repo: string, db: DB, prefix = ""): Race[] {
  const rows = db
    .prepare("SELECT id, path, name, start, end FROM functions WHERE (path = ? OR path LIKE ? || '%') AND path NOT IN (SELECT path FROM files WHERE is_test = 1) ORDER BY path, start")
    .all(prefix, prefix) as { id: string; path: string; name: string; start: number; end: number }[];
  const files = new Map<string, string | null>();
  const out: Race[] = [];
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
    // only functions that read from storage and then write: skips the full parse for the rest
    const body = src.split("\n").slice(r.start - 1, r.end).join("\n");
    if (!/(objects\.|prisma\.|session\.|db\.|repo\w*\.|crud\.|tx\.|\.query\(|select\()/i.test(body)) continue;
    if (!/(create|insert|add|save|register|update|increment|decrement|deduct|debit|credit|withdraw|deposit|consume|spend|reserve|claim|redeem|[-+*]=)/i.test(body)) continue;
    for (const race of racesOf(r.path, src, r)) {
      const short = r.name.split(".").at(-1)!;
      if (lockedByCallers(repo, db, short, files, 3)) continue; // every way in holds a lock
      out.push(race);
    }
  }
  return out;
}

export function renderRaces(rs: Race[], limit = 30): string {
  if (!rs.length) return "No check-then-act races: no function reads, checks and then writes the same thing unprotected.";
  const out = [`${rs.length} check-then-act race${rs.length === 1 ? "" : "s"} (candidates: two requests at once can both pass the check):`, ""];
  for (const r of rs.slice(0, limit)) {
    out.push(`  ${r.name}()  ${r.path}:${r.readLine}`);
    out.push(`    reads ${r.read}() (${r.readLine}), checks \`${r.check.length > 60 ? r.check.slice(0, 59) + "…" : r.check}\` (${r.checkLine}), then ${r.kind === "duplicate" ? "creates" : "changes"} with ${r.write}${r.write.includes("…") ? "" : "()"} (${r.writeLine})`);
    out.push(`    ${r.kind === "duplicate" ? "two at once can both find nothing and both create: a duplicate, or a crash on a unique constraint" : r.kind === "double-transition" ? "two at once can both pass the status check: the change happens twice (accepted, signed or sent twice)" : "two at once can both read the old value: one change is lost, or a limit is passed"}`);
  }
  if (rs.length > limit) out.push(`  … ${rs.length - limit} more (--limit)`);
  return out.join("\n");
}
