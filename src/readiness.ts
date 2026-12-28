/**
 * Production readiness (Stage 5), from code: what each step emits (#50), whether each failure emits a signal
 * someone could alert on (#51), whether success emits a metric (#52), and which functions on the path are tested.
 *
 * Signals are recognised from the call itself (`ctx.logger.error`, `Sentry.captureException`, `metrics.increment`,
 * `posthog.capture`, `tracer.startActiveSpan`), so a local helper named `log()` doesn't count.
 *
 * A failure (a throw, or a return with a 4xx/5xx status) is followed to where it's handled:
 *   - a signal just before it on the same path (`logger.error(…); throw …`),
 *   - the nearest catch on the call chain: one that logs or reports it observes it; one that rethrows passes it on;
 *     one that does neither swallows it (silent),
 *   - the framework's global error handler, if the repo has one that logs or reports (tRPC onError, Express error
 *     middleware, Hono onError, FastAPI/Flask exception handlers), or Sentry set up to catch what's unhandled.
 * Expected failures (not found, forbidden, validation, limits: 4xx) are reported separately: often fine to leave
 * unalerted, but worth seeing.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { e2eFlowSync, type E2E, type Expanded, type FlowStart } from "./e2e.ts";
import { sharedTree } from "./parse.ts";
import { flowOf, type Step } from "./flow.ts";
import type { DB } from "./store.ts";

export type SignalKind = "log" | "error" | "metric" | "event" | "trace";
export interface Signal {
  kind: SignalKind;
  level?: "debug" | "info" | "warn" | "error";
  call: string;
}

const LOG_RECV = /(^|\.)(logger|log|logging|console|logfire|pino|winston|bunyan|structlog|\w*[Ll]ogger|\w*Log)$/;
const LEVELS: Record<string, Signal["level"]> = { debug: "debug", trace: "debug", info: "info", log: "info", warn: "warn", warning: "warn", error: "error", fatal: "error", critical: "error", exception: "error" };

/** What a call emits, if anything. */
export function signalOf(call: string): Signal | null {
  const parts = call.split(".");
  const last = parts.at(-1)!;
  const recv = parts.slice(0, -1).join(".");
  if (/^(captureException|captureMessage|captureError|reportError|trackException|notifyError)$/.test(last) || (/sentry|bugsnag|rollbar|honeybadger|airbrake|errorReporter|newrelic/i.test(recv) && /^(capture|notify|error|report|noticeError)/.test(last))) {
    return { kind: "error", level: "error", call };
  }
  if (/^(startSpan|startActiveSpan|startInactiveSpan|withSpan|startTransaction|startChild)$/.test(last) || (/(^|\.)(tracer|trace|otel|span)$/i.test(recv) && /^(start|with|span)/.test(last))) {
    return { kind: "trace", call };
  }
  if (/(posthog|analytics|segment|mixpanel|amplitude|telemetry|rudder|heap|plausible)/i.test(recv) && /^(capture|track|event|logEvent|record)$/.test(last)) {
    return { kind: "event", call };
  }
  if (/(metric|stats|counter|histogram|gauge|meter|dogstatsd|statsd|prom|instrument|timer)/i.test(recv) && /^(increment|incr|inc|decrement|decr|gauge|timing|timer|histogram|observe|distribution|record|add|set|count)$/.test(last)) {
    return { kind: "metric", call };
  }
  // a CLI's error output: what its user sees, and what a wrapping job's logs capture
  if (/(^|\.)(process\.stderr|sys\.stderr)$/.test(recv) && last === "write") return { kind: "log", level: "error", call };
  if (recv && LOG_RECV.test(recv) && LEVELS[last]) {
    const level = recv.endsWith("console") && last === "log" ? "info" : LEVELS[last];
    return { kind: "log", level, call };
  }
  if (/^logging$|^logger$/.test(recv) && LEVELS[last]) return { kind: "log", level: LEVELS[last], call };
  return null;
}

const errorLevel = (s: Signal) => s.kind === "error" || (s.kind === "log" && s.level === "error");
const signalsIn = (calls: string[]) => calls.map(signalOf).filter((s): s is Signal => !!s);

// ---- global error handlers

export interface GlobalHandler {
  kind: "trpc" | "express" | "hono" | "fastapi" | "flask" | "sentry" | "cli" | "query" | "boundary";
  path: string;
  line: number;
  signals: Signal[]; // what it emits (an empty list: it handles errors but says nothing)
  /** It logs at error level for some failures and lower for others (Documenso: error for 500s, info otherwise). */
  conditional?: boolean;
  /** kind "query": functions a data library runs (TanStack Query queryFn/mutationFn, SWR fetchers), whose throws it
   *  catches and shows as the query's error state. */
  surfaces?: string[];
}

/** Repo-wide error handlers, and whether each emits an error-level signal. */
export function globalHandlers(repo: string, db: DB): GlobalHandler[] {
  const out: GlobalHandler[] = [];
  const files = db.prepare("SELECT path FROM files WHERE is_test = 0").all() as { path: string }[];
  // The calls a named function makes, as written (`errorLogger.error`): from its flow, since the index keeps only
  // bare names (`error`) for linking.
  const fnCalls = (name: string) => {
    const rows = db.prepare("SELECT path, name, start, end FROM functions WHERE short = ? OR name = ?").all(name, name) as { path: string; name: string; start: number; end: number }[];
    const calls: string[] = [];
    for (const r of rows.slice(0, 3)) {
      try {
        const f = flowOf(r.path, readFileSync(join(repo, r.path), "utf8"), r.name, r.start, r.end);
        const walk = (ss: Step[]) => {
          for (const x of ss) {
            if ("calls" in x) calls.push(...x.calls);
            for (const b of x.k === "if" ? [x.then, x.else ?? []] : x.k === "loop" ? [x.body] : x.k === "switch" ? x.cases.map((c) => c.body) : x.k === "try" ? [x.body, x.catch?.body ?? [], x.finally ?? []] : []) walk(b);
          }
        };
        walk(f?.steps ?? []);
      } catch {}
    }
    return calls;
  };
  const PATTERNS: [GlobalHandler["kind"], RegExp][] = [
    ["trpc", /\bonError\s*:\s*(?:\(([^)]*)\)\s*=>\s*)?([\w.]+)?/g],
    ["hono", /\.onError\(\s*(?:async\s*)?\(?([^)]*)\)?\s*=>/g],
    ["express", /\.use\(\s*(?:async\s*)?(?:function\s*\w*)?\(\s*(err|error)\s*,\s*\w+\s*,\s*\w+\s*,\s*\w+\s*\)/g],
    ["fastapi", /@\w+\.exception_handler\(/g],
    ["flask", /@\w+\.errorhandler\(/g],
    ["sentry", /Sentry\.init\(|sentry_sdk\.init\(/g],
    // a command-line program's top level: main().then(ok, onError) / .catch(onError) / try { main() } catch
    ["cli", /\.then\(|\.catch\(|\bcatch\s*\(\s*\w*\s*\)\s*\{|^\s*except\b[^\n]*:\s*$/gm],
  ];
  for (const { path } of files) {
    if (!/\.(ts|tsx|js|mjs|py)$/.test(path)) continue;
    let src = "";
    try {
      src = readFileSync(join(repo, path), "utf8");
    } catch {
      continue;
    }
    const isCli = path.endsWith(".py")
      ? /\bsys\.argv\b|^\s*(import|from) argparse\b|^@click\.(command|group)|\btyper\.Typer\(/m.test(src)
      : /\bprocess\.argv\b/.test(src);
    // React error boundaries: an Expo Router route exporting ErrorBoundary, a Next.js error.tsx, componentDidCatch
    if (/(^|\/)error\.(tsx|jsx|js)$/.test(path) || /export\s+(?:function|const|\{[^}]*)\s*ErrorBoundary\b|componentDidCatch\s*\(/.test(src)) {
      out.push({ kind: "boundary", path, line: Math.max(1, src.slice(0, Math.max(0, src.search(/ErrorBoundary|componentDidCatch/))).split("\n").length), signals: [] });
    }
    // TanStack Query / SWR: the functions they run surface their own throws as the query's error
    if (/\.(tsx?|jsx?|mjs)$/.test(path) && /queryFn|mutationFn|useSWR|useSWRMutation/.test(src)) {
      const names = new Set<string>();
      for (const re of [
        /\b(?:queryFn|mutationFn)\s*:\s*([\w$.]+)\s*[,}\n]/g, // queryFn: fetchEvents
        /\b(?:queryFn|mutationFn)\s*:\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>\s*\{?\s*(?:return\s+)?(?:await\s+)?([\w$.]+)\s*\(/g, // queryFn: () => fetchEvents(x)
        /\buseSWR(?:Mutation|Infinite)?\s*(?:<[^>]*>)?\(\s*[^,]+,\s*(?:(?:async\s*)?\([^)]*\)\s*=>\s*(?:await\s+)?)?([\w$.]+)/g, // useSWR(key, fetcher)
      ]) for (const m of src.matchAll(re)) names.add(m[1].split(".").pop()!);
      if (names.size) out.push({ kind: "query", path, line: src.slice(0, src.search(/queryFn|mutationFn|useSWR/)).split("\n").length, signals: [], surfaces: [...names] });
    }
    if (!/onError|\.use\(|exception_handler|errorhandler|Sentry\.init|sentry_sdk\.init/.test(src) && !isCli) continue;
    // client-side React Query onError callbacks aren't server error handlers
    if (/\.tsx$/.test(path) && !/server/.test(path)) continue;
    for (const [kind, re] of PATTERNS) {
      for (const m of src.matchAll(re)) {
        const line = src.slice(0, m.index).split("\n").length;
        // a server-side tRPC adapter, not a client hook's onError option
        if (kind === "trpc" && !/fetchRequestHandler|createHTTPHandler|createHTTPServer|trpcServer|createExpressMiddleware|createNextApiHandler|createFastifyPlugin|nodeHTTPRequestHandler/.test(src)) continue;
        if (kind === "cli" && !isCli) continue;
        if (kind === "sentry") {
          out.push({ kind, path, line, signals: [{ kind: "error", level: "error", call: "Sentry (unhandled errors)" }] });
          continue;
        }
        // what the handler does: the next ~25 lines, plus the function it calls (one level)
        const body = src.split("\n").slice(line - 1, line + (kind === "cli" ? 10 : 25)).join("\n");
        const calls = [...body.matchAll(/([\w$.]+)\s*\(/g)].map((x) => x[1]);
        const sigs = signalsIn(calls);
        for (const c of calls.slice(0, 6)) if (!sigs.length || !sigs.some(errorLevel)) sigs.push(...signalsIn(fnCalls(c.split(".").at(-1)!)));
        if (kind === "cli" && !sigs.some(errorLevel)) continue; // only the ones that report
        const conditional = sigs.some(errorLevel) && sigs.some((x) => x.kind === "log" && (x.level === "info" || x.level === "warn" || x.level === "debug"));
        out.push({ kind, path, line, signals: sigs, ...(conditional ? { conditional } : {}) });
      }
    }
  }
  const seen = new Set<string>();
  return out.filter((h) => !seen.has(`${h.kind}:${h.path}:${h.line}`) && !!seen.add(`${h.kind}:${h.path}:${h.line}`));
}

// ---- failure paths

export interface Failure {
  at: string; // path:line
  what: string; // the throw or return
  expected: boolean; // a 4xx: not found, forbidden, invalid, limit
  observed: string | null; // how: "logged just before", "caught and logged at x", "global tRPC handler at x"; null = silent
  swallowedAt?: string; // a catch in another function that neither signals nor rethrows
  handledLocally?: boolean; // caught by a catch in the function that threw it
  path: string[]; // the functions from the entry to the failure
}

const EXPECTED = /\.retry\(|NOT_FOUND|NotFound|UNAUTHORI[SZ]ED|FORBIDDEN|INVALID|BAD_REQUEST|LIMIT|ALREADY|CONFLICT|EXPIRED|status_code\s*=\s*4\d\d|\b40[0-9]\b|\b4[1-2][0-9]\b|ValidationError|PermissionDenied|Unauthori[sz]ed|Forbidden/;

interface Frame {
  catchSignals: Signal[] | null; // the catch's own signals; null = no catch (try/finally)
  catchRethrows: boolean;
  at: string;
  fn: string; // the function the try is in: a throw caught in its own function is local control flow
}

function catchInfo(s: Extract<Step, { k: "try" }>): { signals: Signal[]; rethrows: boolean } {
  const calls: string[] = [];
  let rethrows = false;
  const walk = (ss: Step[]) => {
    for (const x of ss) {
      if ("calls" in x) calls.push(...x.calls);
      if (x.k === "throw") rethrows = true;
      for (const b of x.k === "if" ? [x.then, x.else ?? []] : x.k === "loop" ? [x.body] : x.k === "switch" ? x.cases.map((c) => c.body) : x.k === "try" ? [x.body, x.catch?.body ?? [], x.finally ?? []] : []) walk(b);
    }
  };
  walk(s.catch?.body ?? []);
  return { signals: signalsIn(calls), rethrows };
}

/**
 * Whether a throw in function `fid` is caught and logged on every way up to an entry point: each call to it is
 * inside a try whose catch logs or reports (or rethrows to a caller that does), climbing through the callers in
 * the index. Returns the first path that reaches the top unlogged, or null when every path is logged.
 */
/**
 * Failures as the questions see them, so the page's tiles and the questions agree: a throw every caller above
 * catches and logs is observed; one "caught and logged" on the way the flow view took but not on another caller's
 * way is silent. (The flow view expands a function only where it first appears.)
 */
export function reconcileFailures(repo: string, db: DB, failures: Failure[]): Failure[] {
  const fnAt = db.prepare("SELECT id FROM functions WHERE path = ? AND start <= ? AND end >= ? ORDER BY end - start LIMIT 1");
  const memo = new Map<string, string[] | null>();
  const pathOf = (at: string) => {
    const m = /^(.+):(\d+)$/.exec(at);
    const fid = m ? (fnAt.get(m[1], Number(m[2]), Number(m[2])) as { id: string } | undefined)?.id : undefined;
    if (!fid) return undefined;
    if (!memo.has(fid)) memo.set(fid, unloggedPath(repo, db, fid));
    return memo.get(fid);
  };
  for (const f of failures) {
    if (f.expected || f.handledLocally) continue;
    if (!f.observed && !f.swallowedAt && pathOf(f.at) === null) f.observed = "caught and logged by every caller above";
    else if (f.observed && /^caught and logged at/.test(f.observed) && (pathOf(f.at)?.length ?? 0) > 1) f.observed = null;
  }
  return failures;
}

export function unloggedPath(repo: string, db: DB, fid: string, depth = 0, seen = new Set<string>()): string[] | null {
  if (seen.has(fid)) return null; // a cycle: the other paths decide
  seen.add(fid);
  const fn = db.prepare("SELECT id, path, name, short, start, end FROM functions WHERE id = ?").get(fid) as { id: string; path: string; name: string; short: string; start: number; end: number } | undefined;
  if (!fn) return [];
  if (db.prepare("SELECT 1 FROM entries WHERE target_id = ?").get(fid) || depth >= 6) return [`${fn.name}()`];
  const named = (db.prepare("SELECT id, path, name, start, end FROM functions WHERE callees LIKE ?").all(`%"${fid}"%`) as { id: string; path: string; name: string; start: number; end: number }[]).filter((c) => c.id !== fid);
  // calls from code no named function holds: an inline handler (Deno.serve(async (req) => …)), a script's top level
  const inFile = (db.prepare("SELECT start, end FROM functions WHERE path = ?").all(fn.path) as { start: number; end: number }[]);
  const re = new RegExp(`\\b${fn.short.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\(`);
  const read = (p: string) => {
    try {
      return readFileSync(join(repo, p), "utf8");
    } catch {
      return "";
    }
  };
  const sites: { path: string; line: number; caller: { id: string; name: string } | null }[] = [];
  for (const c of named) {
    const lines = read(c.path).split("\n");
    for (let i = c.start - 1; i < Math.min(c.end, lines.length); i++) if (re.test(lines[i])) sites.push({ path: c.path, line: i + 1, caller: c });
  }
  const own = read(fn.path).split("\n");
  own.forEach((l, i) => {
    const line = i + 1;
    if (!re.test(l) || (line >= fn.start && line <= fn.end)) return;
    // not inside a named function (those are the callers above), or inside one that only defines inline handlers
    if (!inFile.some((f) => f.start <= line && f.end >= line)) sites.push({ path: fn.path, line, caller: null });
  });
  if (!sites.length) return [`${fn.name}()`]; // nothing calls it that we can see: the top
  for (const site of sites) {
    const how = caughtAround(site.path, read(site.path), site.line);
    if (how === "logged") continue;
    if (!site.caller) return [`${site.path.split("/").pop()}:${site.line}`, `${fn.name}()`]; // an inline handler: the top
    const up = unloggedPath(repo, db, site.caller.id, depth + 1, seen);
    if (up) return [...up, `${fn.name}()`];
  }
  return null;
}

/**
 * Whether a call on this line is inside a try whose catch logs or reports (a catch that rethrows passes it on to
 * the next try out), read from the syntax tree: JS/TS, Python, Swift and Kotlin.
 */
export function caughtAround(path: string, src: string, line: number): "logged" | "no" {
  let tree;
  try {
    tree = sharedTree(path, src);
  } catch {
    return "no";
  }
  if (!tree) return "no";
  const textAt = src.split("\n")[line - 1] ?? "";
  const col = Math.max(0, textAt.search(/\S/));
  let n = tree.rootNode.descendantForPosition({ row: line - 1, column: col });
  for (let child = n, p = n?.parent; p; child = p, p = p.parent) {
    const t = p.type;
    if (t !== "try_statement" && t !== "do_statement" && t !== "try_expression") continue;
    const handlers = p.namedChildren.filter((c) => c && /catch|except/.test(c.type));
    // the call must be in the try's body, not in a catch or finally
    if (!child || handlers.some((h) => h!.id === child!.id) || /finally/.test(child.type)) continue;
    for (const h of handlers) {
      const calls = [...h!.text.matchAll(/([\w$.]+)\s*\(/g)].map((m) => m[1]);
      const logs = calls.map(signalOf).some((sg) => !!sg && errorLevel(sg));
      const rethrows = /\b(throw|raise)\b/.test(h!.text);
      if (logs && !rethrows) return "logged";
    }
  }
  return "no";
}

export function failuresOf(flow: E2E, handlers: GlobalHandler[], entryKind: string): Failure[] {
  const out: Failure[] = [];
  const seen = new Set<string>();
  const global = handlers.filter((h) =>
    entryKind === "procedure" ? h.kind === "trpc" || h.kind === "sentry" : entryKind === "cli" ? h.kind === "cli" || h.kind === "sentry" : h.kind !== "trpc" && h.kind !== "cli",
  );
  // functions the flow calls somewhere: a local function it defines (a handler, a helper) that is also called is
  // followed through its calls, inside their try blocks, not from where it's defined
  const called = new Set<string>();
  (function collect(x: Expanded, depth: number) {
    if (depth > 12) return;
    const steps = (ss: Step[]) => {
      for (const st of ss) {
        if (st.k !== "defines" && "calls" in st) for (const c of st.calls) called.add(c.split(".").pop()!);
        for (const t of (st as any).targets ?? []) if (t.flow) collect(t.flow, depth + 1);
        for (const b of st.k === "if" ? [st.then, st.else ?? []] : st.k === "switch" ? st.cases.map((c) => c.body) : st.k === "loop" || st.k === "returnsFn" ? [st.body] : st.k === "try" ? [st.body, st.catch?.body ?? [], st.finally ?? []] : []) steps(b);
      }
    };
    steps(x.steps);
  })(flow.root, 0);
  const visit = (x: Expanded, frames: Frame[], chain: string[]) => {
    const key = `${x.path}:${x.start}`;
    if (seen.has(key + frames.length)) return;
    seen.add(key + frames.length);
    const name = x.fid ? `${x.name}()` : x.name;
    const walk = (steps: Step[], frames: Frame[], before: Signal[], caught: string | null = null) => {
      let prior = [...before]; // signals earlier on this path, since the last branch
      for (const s of steps) {
        const sigs = "calls" in s ? signalsIn(s.calls) : [];
        if (s.k === "throw" || (s.k === "return" && /\b(status\(\s*[45]\d\d|status:\s*[45]\d\d|[45]\d\d\s*\))/.test(s.value))) {
          const what = s.k === "throw" ? `throw ${s.value}` : `return ${s.value}`;
          const f: Failure = { at: `${x.path}:${s.line}`, what, expected: EXPECTED.test(s.value), observed: null, path: [...chain, name] };
          if ([...prior, ...sigs].some(errorLevel)) f.observed = "logged or reported just before";
          else if (s.k === "throw") {
            for (let i = frames.length - 1; i >= 0 && !f.observed; i--) {
              const fr = frames[i];
              if (!fr.catchSignals) continue; // try/finally: passes through
              if (fr.catchSignals.some(errorLevel)) f.observed = `caught and logged at ${fr.at}`;
              else if (!fr.catchRethrows) {
                // thrown and caught in the same function: control flow (try to parse, fall back), not a hidden failure
                if (fr.fn === key) f.handledLocally = true;
                else f.swallowedAt = fr.at;
                break;
              }
            }
            if (!f.observed && !f.swallowedAt) {
              // run by a data library that shows the error (TanStack Query, SWR): on the path, the function it runs
              const names = [...chain, name].map((n) => n.replace(/\(\)$/, "").split(".").pop()!);
              const q = handlers.find((g) => g.kind === "query" && g.surfaces?.some((fn) => names.includes(fn)));
              if (q) f.observed = `the data library it runs under shows it as an error state (${q.path}:${q.line})`;
              // thrown while a screen renders (in the screen's own component, not a handler it defines): an error
              // boundary shows it
              const b = handlers.find((g) => g.kind === "boundary");
              if (!f.observed && b && entryKind === "screen" && chain.length === 0 && frames.length === 0) f.observed = `an error boundary shows it (${b.path}:${b.line})`;
            }
            if (!f.observed && !f.swallowedAt) {
              const h = global.find((g) => g.signals.some(errorLevel));
              if (h) f.observed = `${h.kind === "sentry" ? "Sentry" : `global ${h.kind} error handler${h.conditional ? " (error level for some failures only)" : ""}`} at ${h.path}:${h.line}`;
            }
          }
          // what a catch was given, thrown on as it came, is the failure it was before, not one more
          const again = caught !== null && s.k === "throw" && [caught, ""].includes(s.value.trim());
          if (!again || f.observed) out.push(f);
        }
        prior.push(...sigs);
        // calls made here run inside the current frames: a throw inside them is caught by these catches
        for (const t of (s as any).targets ?? []) {
          if (!t.flow) continue;
          if (s.k === "defines" && called.has(String(t.call ?? "").split(".").pop() ?? "")) continue;
          visit(t.flow, frames, [...chain, name]);
        }
        if (s.k === "if") (walk(s.then, frames, prior, caught), walk(s.else ?? [], frames, prior, caught));
        else if (s.k === "switch") for (const c of s.cases) walk(c.body, frames, prior, caught);
        else if (s.k === "loop") walk(s.body, frames, prior, caught);
        else if (s.k === "returnsFn") walk(s.body, frames, prior);
        else if (s.k === "try") {
          const ci = catchInfo(s);
          const frame: Frame = { catchSignals: s.catch ? ci.signals : null, catchRethrows: ci.rethrows, at: `${x.path}:${s.catch?.body[0]?.line ?? s.line}`, fn: key };
          walk(s.body, [...frames, frame], prior);
          if (s.catch) walk(s.catch.body, frames, prior, /\w+/.exec(s.catch.param)?.[0] ?? "");
          if (s.finally) walk(s.finally, frames, prior);
        }
        if (s.k === "if" || s.k === "switch" || s.k === "try") prior = [...before]; // past a branch: what happened inside it may not have
      }
    };
    walk(x.steps, frames, []);
  };
  visit(flow.root, [], []);
  return out;
}

// ---- per entry

export interface Readiness {
  entry: { app: string; kind: string; label: string; path: string; line: number };
  failures: Failure[];
  /** Where signals fire on the flow, by line range: what the page marks on each chart box. */
  spots: { path: string; start: number; end: number; kinds: string[] }[];
  /** Functions on the flow, and whether a test reaches them. */
  fns: { path: string; start: number; end: number; tested: boolean }[];
  signals: Record<SignalKind, number>; // across the whole flow
  successSignal: "metric" | "event" | "log" | null; // the strongest signal outside catch blocks and failure branches
  tested: { functions: number; withTests: number };
  /** Tests that drive this entry from outside (HTTP, a browser, a tRPC client): they reach its whole flow. */
  e2eTests: string[];
}

export function readinessOf(repo: string, db: DB, start: FlowStart, handlers: GlobalHandler[]): Readiness | null {
  let flow: E2E | null;
  try {
    flow = e2eFlowSync(repo, db, start, 3, 120);
  } catch {
    return null;
  }
  return flow ? readinessOfFlow(db, flow, start.kind, handlers) : null;
}

/** Readiness for a flow already traced (the page traces each entry once). */
export function readinessOfFlow(db: DB, flow: E2E, entryKind: string, handlers: GlobalHandler[]): Readiness {
  const counts: Record<SignalKind, number> = { log: 0, error: 0, metric: 0, event: 0, trace: 0 };
  let success: Readiness["successSignal"] = null;
  const rank = { log: 1, event: 2, metric: 3 } as const;
  const fns = new Map<string, boolean>();
  const fnRanges: Readiness["fns"] = [];
  const spots: Readiness["spots"] = [];
  const testsOf = db.prepare("SELECT tests FROM functions WHERE id = ?");
  const e2eTests = (db.prepare("SELECT DISTINCT test FROM entry_tests WHERE app = ? AND label = ? AND path = ?").all(flow.entry.app, flow.entry.label, flow.entry.path) as { test: string }[]).map((r) => r.test);
  const indirect = db.prepare("SELECT 1 FROM indirect_tests WHERE fid = ? LIMIT 1");
  const visit = (x: Expanded) => {
    if (x.fid && !fns.has(x.fid)) {
      const t = (testsOf.get(x.fid) as { tests: string } | undefined)?.tests ?? "[]";
      fns.set(x.fid, e2eTests.length > 0 || t !== "[]" || !!indirect.get(x.fid));
      fnRanges.push({ path: x.path, start: x.start, end: x.end, tested: fns.get(x.fid)! });
    }
    const walk = (steps: Step[], failing: boolean) => {
      for (const s of steps) {
        const here = "calls" in s ? signalsIn(s.calls) : [];
        if (here.length) {
          const lines = s.k === "do" ? s.lines : [s.line];
          spots.push({ path: x.path, start: Math.min(...lines), end: Math.max(...lines), kinds: [...new Set(here.map((g) => (g.kind === "log" ? `log:${g.level}` : g.kind)))] });
        }
        for (const sig of here) {
          counts[sig.kind]++;
          if (!failing && (sig.kind === "metric" || sig.kind === "event" || (sig.kind === "log" && sig.level !== "error" && sig.level !== "debug"))) {
            const k = sig.kind as keyof typeof rank;
            if (!success || rank[k] > rank[success]) success = k;
          }
        }
        for (const t of (s as any).targets ?? []) if (t.flow) visit(t.flow);
        if (s.k === "if") {
          const thenFails = s.then.some((y) => y.k === "throw");
          walk(s.then, failing || thenFails);
          walk(s.else ?? [], failing);
        } else if (s.k === "switch") for (const c of s.cases) walk(c.body, failing);
        else if (s.k === "loop" || s.k === "returnsFn") walk(s.body, failing);
        else if (s.k === "try") (walk(s.body, failing), walk(s.catch?.body ?? [], true), walk(s.finally ?? [], failing));
      }
    };
    walk(x.steps, false);
  };
  visit(flow.root);
  return {
    entry: flow.entry,
    failures: failuresOf(flow, handlers, entryKind),
    spots,
    fns: fnRanges,
    signals: counts,
    successSignal: success,
    tested: { functions: fns.size, withTests: [...fns.values()].filter(Boolean).length },
    e2eTests,
  };
}

export function renderReadiness(rs: Readiness[], handlers: GlobalHandler[], limit = 25, alerts?: { rules: number; errorsWatched: boolean; watchedMetrics: number; unwatchedMetrics: number }): string {
  const out: string[] = [];
  if (alerts)
    out.push(
      alerts.rules
        ? `Alerts in code: ${alerts.rules} rule${alerts.rules === 1 ? "" : "s"}; ${alerts.errorsWatched ? "reported errors page someone" : "nothing alerts on reported errors"}; ${alerts.watchedMetrics} metric${alerts.watchedMetrics === 1 ? "" : "s"} watched, ${alerts.unwatchedMetrics} not (cis alerts).`
        : "Alerts in code: none found (cis alerts --rules <infra repo>; alerts kept in monitoring tools come with #55). A logged failure pages no one unless an alert watches it.",
    );
  const h = handlers.filter((x) => x.signals.some(errorLevel));
  out.push(
    h.length
      ? `Global error handlers that log or report: ${h.map((x) => `${x.kind} (${x.path}:${x.line})${x.conditional ? ": at error level for some failures only, info for the rest; check which would page anyone" : ""}`).join("; ")}`
      : "No global error handler that logs or reports: an error nobody catches leaves no trace.",
    "",
    "entry                                      failures  silent  expected  success signal  tested",
    "─".repeat(96),
  );
  for (const r of rs.slice(0, limit)) {
    const unexpected = r.failures.filter((f) => !f.expected && !f.handledLocally);
    const silent = unexpected.filter((f) => !f.observed);
    out.push(
      `${r.entry.label.slice(0, 42).padEnd(42)} ${String(r.failures.length).padStart(8)}  ${String(silent.length).padStart(6)}  ${String(r.failures.length - unexpected.length).padStart(8)}  ${(r.successSignal ?? "none").padEnd(14)}  ${r.tested.withTests}/${r.tested.functions}`,
    );
  }
  if (rs.length > limit) out.push(`… ${rs.length - limit} more (--limit)`);
  const silent = rs.flatMap((r) => r.failures.filter((f) => !f.expected && !f.observed && !f.handledLocally).map((f) => ({ r, f })));
  const onPath = rs.slice(0, Math.min(rs.length, 7));
  const quiet = onPath.filter((r) => r.successSignal !== "metric" && r.successSignal !== "event");
  if (quiet.length) out.push("", `No metric or event when these succeed, so nothing can tell you they stopped working: ${quiet.map((r) => r.entry.label).join(", ")}`);
  if (silent.length) {
    out.push("", `Failures handled without any signal (${silent.length}): no log, report or handler sees them. Check each is meant to be quiet.`);
    const seen = new Set<string>();
    for (const { r, f } of silent) {
      if (seen.has(f.at)) continue;
      seen.add(f.at);
      if (seen.size > 15) break;
      out.push(`  ${f.at}  ${f.what.slice(0, 70)}`);
      out.push(`    via ${r.entry.label}: ${f.path.join(" → ")}${f.swallowedAt ? `; swallowed by the catch at ${f.swallowedAt}` : ""}`);
    }
  }
  out.push("", "failures: throws and 4xx/5xx returns on the flow · silent: unexpected ones no log, report or handler sees · expected: 4xx (not found, forbidden, invalid, limits) · success signal: the strongest signal outside failure paths (metric > event > log) · tested: functions on the flow with tests, direct or through a caller");
  return out.join("\n");
}

// ---- on the review card (#56): what a change does to readiness

export interface ChangeWarning {
  id: string; // the function, or the file when no function contains the line
  name: string;
  problem: string;
}

/** Added and removed lines of a change, from `git diff -U0` (head null = the working tree). */
function diffLines(repo: string, base: string, head: string | null): { added: Map<string, Set<number>>; removed: { path: string; text: string }[]; addedText: Map<string, string[]> } {
  const out = execFileSync("git", ["-C", repo, "diff", "-U0", "--no-color", base, ...(head ? [head] : [])], { maxBuffer: 1 << 28 }).toString();
  const added = new Map<string, Set<number>>();
  const addedText = new Map<string, string[]>();
  const removed: { path: string; text: string }[] = [];
  let path = "";
  let line = 0;
  for (const l of out.split("\n")) {
    if (l.startsWith("+++ ")) path = l.slice(4).replace(/^b\//, "");
    else if (l.startsWith("@@")) line = Number(/\+(\d+)/.exec(l)?.[1] ?? 0);
    else if (l.startsWith("+") && !l.startsWith("+++")) {
      if (!added.has(path)) (added.set(path, new Set()), addedText.set(path, []));
      added.get(path)!.add(line++);
      addedText.get(path)!.push(l.slice(1));
    } else if (l.startsWith("-") && !l.startsWith("---")) removed.push({ path, text: l.slice(1) });
  }
  return { added, removed, addedText };
}

/**
 * Readiness problems a change introduces: a failure it adds that nothing reports (traced through every entry
 * whose flow reaches it), and a metric or event it removes. Needs the index to match the code under review.
 */
export function changeWarnings(repo: string, db: DB, base: string, head: string | null, changedPaths: string[]): ChangeWarning[] {
  const out: ChangeWarning[] = [];
  let d: ReturnType<typeof diffLines>;
  try {
    d = diffLines(repo, base, head);
  } catch {
    return out;
  }
  const fnAt = db.prepare("SELECT id, name FROM functions WHERE path = ? AND start <= ? AND end >= ? ORDER BY end - start LIMIT 1");
  // removed metrics and events: a signal call on a removed line that no added line in that file calls again
  for (const r of d.removed) {
    for (const m of r.text.matchAll(/([\w$.]+)\s*\(/g)) {
      const sig = signalOf(m[1]);
      if (!sig || (sig.kind !== "metric" && sig.kind !== "event")) continue;
      if ((d.addedText.get(r.path) ?? []).some((t) => t.includes(m[1] + "("))) continue;
      out.push({ id: r.path, name: r.path.split("/").at(-1)!, problem: `removes a ${sig.kind}: ${r.text.trim().slice(0, 60)}` });
    }
  }
  // added failures nothing reports: trace the entries whose flows go through the changed files
  const touched = new Set(changedPaths.filter((p) => d.added.has(p)));
  if (!touched.size) return out;
  const handlers = globalHandlers(repo, db);
  const seen = new Set<string>();
  for (const e of db.prepare("SELECT * FROM entries").all() as any[]) {
    const start: FlowStart = { app: e.app, kind: e.kind, label: e.label, path: e.path, line: e.line, targetId: e.target_id, span: e.span_start ? [e.span_start, e.span_end] : null, module: !!e.module };
    const rd = readinessOf(repo, db, start, handlers);
    for (const f of rd?.failures ?? []) {
      if (f.observed || f.expected || f.handledLocally || seen.has(f.at)) continue;
      const i = f.at.lastIndexOf(":");
      const path = f.at.slice(0, i);
      const line = Number(f.at.slice(i + 1));
      if (!d.added.get(path)?.has(line)) continue;
      seen.add(f.at);
      const fn = fnAt.get(path, line, line) as { id: string; name: string } | undefined;
      out.push({
        id: fn?.id ?? path,
        name: fn?.name ?? path,
        problem: `adds a failure nothing reports: ${f.what.slice(0, 50)} (line ${line}${f.swallowedAt ? `, swallowed at ${f.swallowedAt}` : ""}; via ${e.label})`,
      });
    }
  }
  return out;
}
