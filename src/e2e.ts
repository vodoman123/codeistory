/**
 * End-to-end flows (#32): follow an entry point through the code, one app at a time.
 *
 * Each function's branch structure (flow.ts) is stitched to the next along the calls it makes, to a depth
 * limit and a line budget, so a real app's flow stays readable (~40 lines by default). Every call on the
 * way is one of:
 *   ▾ expanded   its own flow is shown underneath
 *   ▸ collapsed  resolvable, but past the depth or the budget (raise --depth to open it)
 *   ↺ repeat     already shown above, or recursion
 *   → package    a call into another workspace package: one box, not its code
 *   ⇢ boundary   where the flow leaves the code: database, http, queue, or a third-party SDK
 *   ? unknown    a function call that doesn't resolve, shown rather than guessed (docs/DESIGN.md rule 3)
 * A React component is followed from where it's shown (`<Cart />`), as a call is. One that only draws (a heading, a
 * button that passes its tap on) isn't on the flow; its lines are kept in `drawn`, so that a rule can still cite them.
 * Method calls on local objects (`c.header()`, `items.map()`) aren't shown as unknown: they're the noise
 * that would bury the flow. Resolution improves with types (#7); following a flow into another service
 * needs runtime traces (#14).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appOf, loadWorkspace, type App } from "./apps.ts";
import { callName, typeHead, flowOf, flowOfModule, renderWith, type Flow, type Step } from "./flow.ts";
import * as gitlog from "./gitlog.ts";
import { LinkIndex, moduleKey } from "./links.ts";
import { branchLabels, current } from "./infer.ts";
import { Overlay } from "./overlay.ts";
import { initParsers, isSourcePath, type Binding, type FileFacts } from "./parse.ts";
import { indexRun, type DB } from "./store.ts";

export type Boundary = "database" | "http" | "queue" | "sdk";

/** Packages that mean the flow leaves the code. Matched on the import specifier. */
const BOUNDARIES: [RegExp, Boundary][] = [
  [/^(@prisma\/client|prisma|drizzle-orm|knex|kysely|mongoose|mongodb|sequelize|typeorm|pg|postgres|mysql2?|sqlite3|better-sqlite3|@supabase\/supabase-js|@supabase\/ssr|redis|ioredis|@upstash\/redis|firebase\/firestore|@planetscale\/database|@neondatabase\/serverless|sqlalchemy|psycopg2?|asyncpg|pymongo|motor|peewee|django\.db|redis\.asyncio|sqlmodel)(\/|\.|$)/, "database"],
  [/^(axios|node-fetch|got|ky|undici|superagent|cross-fetch|ofetch|requests|httpx|aiohttp|urllib3|urllib\.request)(\/|\.|$)/, "http"],
  [/^(bullmq|bull|bee-queue|amqplib|kafkajs|@aws-sdk\/client-sqs|@google-cloud\/pubsub|celery|pika|kombu|rq|nats)(\/|\.|$)/, "queue"],
  [/^(stripe|@aws-sdk\/|aws-sdk|boto3|openai|@anthropic-ai\/sdk|anthropic|firebase|firebase-admin|twilio|@sendgrid\/mail|resend|nodemailer|@slack\/|googleapis|expo-(?:notifications|location|camera|file-system|secure-store|web-browser|auth-session|apple-authentication|contacts|calendar|media-library|sensors|sms|mail-composer))(\/|\.|$)/, "sdk"],
];
const GLOBAL_BOUNDARIES: Record<string, Boundary> = { fetch: "http", XMLHttpRequest: "http" };
const BUILTINS = new Set(
  "console JSON Math Object Array Promise String Number Boolean Date Map Set WeakMap Symbol Error TypeError RegExp parseInt parseFloat isNaN setTimeout clearTimeout setInterval clearInterval queueMicrotask structuredClone encodeURIComponent decodeURIComponent encodeURI decodeURI require Buffer URL URLSearchParams Response Request Headers FormData Blob AbortController TextEncoder TextDecoder crypto process globalThis Reflect Proxy BigInt print len range str int float dict list set tuple isinstance getattr setattr hasattr super open sorted enumerate zip map filter any all min max sum abs round type iter next repr format vars id hash".split(" "),
);

export interface Target {
  call: string;
  kind: "fn" | "package" | "boundary" | "unknown";
  fid?: string;
  path?: string;
  pkg?: string;
  boundary?: Boundary;
  state?: "expanded" | "collapsed" | "repeat";
  flow?: Expanded;
}

export interface Expanded extends Flow {
  fid?: string;
  app: string;
  gaps: string[];
  tests: number;
  summary?: string; // inferred (#37): what the function does, if a model has written it for this code
}

export interface E2E {
  entry: { app: string; kind: string; label: string; path: string; line: number };
  root: Expanded;
  depth: number;
  shown: number; // functions expanded
  collapsed: number;
  unknown: string[];
  boundaries: Boundary[];
  /** Components on the flow that only draw, and what they call: not shown, and no part of what the flow does. */
  drawn: { path: string; start: number; end: number }[];
  followed: boolean; // whether it went into a component, or a handler written in one
  overlay?: Overlay; // not serialised: health marks are computed while rendering
}

interface Ctx {
  repo: string;
  db: DB;
  links: LinkIndex;
  facts: Map<string, FileFacts>;
  apps: App[];
  app: string;
  maxDepth: number;
  budget: number; // lines left
  seen: Set<string>;
  components: boolean; // follow <Cart />
  drawn: Map<string, { path: string; start: number; end: number }>;
  files: Map<string, string>;
  fnRow: ReturnType<DB["prepare"]>;
  stats: { shown: number; collapsed: number; followed: boolean; unknown: Set<string>; boundaries: Set<Boundary> };
}

const boundaryOf = (spec: string): Boundary | undefined => BOUNDARIES.find(([rx]) => rx.test(spec))?.[1];
const isRelative = (spec: string) => spec.startsWith(".") || spec.startsWith("@/") || spec.startsWith("~/");

/** The current code's facts and links, from the index. */
const linksMemo = new Map<string, { at: string; value: { links: LinkIndex; facts: Map<string, FileFacts>; apps: App[] } }>();

/** The current code's facts and links, from the index; built once per index version per process. */
export function loadLinks(repo: string, db: DB): { links: LinkIndex; facts: Map<string, FileFacts>; apps: App[] } {
  const at = indexRun(db);
  const hit = linksMemo.get(repo);
  if (hit && hit.at === at) return hit.value;
  const value = buildLinks(repo, db);
  linksMemo.set(repo, { at, value });
  return value;
}

function buildLinks(repo: string, db: DB): { links: LinkIndex; facts: Map<string, FileFacts>; apps: App[] } {
  const ws = loadWorkspace(repo, gitlog.listFiles(repo), isSourcePath);
  const links = new LinkIndex(ws.aliases);
  const facts = new Map<string, FileFacts>();
  for (const r of db.prepare("SELECT path, facts FROM file_cache").all() as { path: string; facts: string }[]) {
    const ff = JSON.parse(r.facts) as FileFacts;
    facts.set(r.path, ff);
    links.set(r.path, ff);
  }
  links.flush();
  return { links, facts, apps: ws.apps };
}

function source(ctx: Ctx, path: string): string {
  let s = ctx.files.get(path);
  if (s === undefined) {
    s = readFileSync(join(ctx.repo, path), "utf8");
    ctx.files.set(path, s);
  }
  return s;
}

/**
 * Where a type name used in `path` comes from (#7): an alias in that file (`SessionDep = Annotated[Session, …]`,
 * `type Db = PrismaClient`), followed through imports into other repo modules, to a package or a repo class.
 */
function typeOrigin(ctx: Ctx, path: string, type: string, depth = 0): { pkg: string } | { cls: string; path: string } | null {
  if (depth > 4) return null;
  const root = type.split(".")[0];
  const src = (() => {
    try {
      return source(ctx, path);
    } catch {
      return "";
    }
  })();
  const esc = root.replace(/[$]/g, "\\$");
  const alias = new RegExp(`^(?:export\\s+)?(?:type\\s+${esc}\\s*=|${esc}\\s*(?::\\s*TypeAlias\\s*)?=)\\s*([^\\n;]+)`, "m").exec(src);
  if (alias && type === root) {
    const head = typeHead(alias[1]);
    if (head && head !== root) return typeOrigin(ctx, path, head, depth + 1);
  }
  const binding = (ctx.facts.get(path)?.bindings ?? []).find((b) => b.name === root);
  if (binding) {
    if (!isRelative(binding.spec)) {
      const key = ctx.links.importKeyOf(path, binding.spec);
      const local = key ? [...ctx.links.paths()].find((p) => moduleKey(p) === key) : undefined;
      if (!local) return { pkg: binding.spec };
      return typeOrigin(ctx, local, binding.imported === "default" || binding.imported === "*" ? root : binding.imported, depth + 1);
    }
    const key = ctx.links.importKeyOf(path, binding.spec);
    const local = key ? [...ctx.links.paths()].find((p) => moduleKey(p) === key) : undefined;
    if (local) return typeOrigin(ctx, local, binding.imported === "default" || binding.imported === "*" ? root : binding.imported, depth + 1);
    return null;
  }
  if (ctx.facts.get(path)?.functions.some((f) => f.name.startsWith(`${root}.`))) return { cls: root, path };
  return null;
}

/** A call on a typed parameter: `session.delete()` with `session: SessionDep`, `repo.save()` with `repo: UserRepo`. */
function resolveTyped(ctx: Ctx, path: string, call: string, type: string): Target | null {
  const prop = call.split(".").at(-1)!;
  const origin = typeOrigin(ctx, path, type);
  if (!origin) return null;
  if ("pkg" in origin) {
    const kind = boundaryOf(origin.pkg);
    return kind ? { call, kind: "boundary", boundary: kind, pkg: origin.pkg } : null;
  }
  const hits = ctx.links.resolve(origin.path, prop).filter((h) => h.fn.name === `${origin.cls}.${prop}`);
  const all = hits.length ? hits : [...ctx.links.idsOf(origin.path)].filter((id) => id.endsWith(`::${origin.cls}.${prop}`)).map((id) => ({ id, path: origin.path }));
  return all.length === 1 ? fnTarget(ctx, call, all[0].id, all[0].path) : null;
}

/** What a call in `path` reaches. null = a method on a local object: not worth a box. */
function resolveCall(ctx: Ctx, path: string, call: string, locals: Set<string> = new Set(), types: Record<string, string> = {}): Target | null {
  const ff = ctx.facts.get(path);
  const bindings: Binding[] = ff?.bindings ?? [];
  const parts = call.split(".");
  const root = parts[0];
  const prop = parts.at(-1)!;
  if (root === "…" || root === "this" || root === "super") return null;
  // a Swift value of a shared Kotlin framework's type: into the shared module (the parser recorded which)
  if (path.endsWith(".swift")) {
    const recv = root === "self" && parts.length === 3 ? parts[1] : parts.length === 2 ? root : "";
    const fn = recv ? ff?.functions.find((f) => f.calls.some((c) => c.startsWith("kmp:") && c.endsWith(`.${prop}`))) : undefined;
    const spec = fn?.calls.find((c) => c.startsWith("kmp:") && c.endsWith(`.${prop}`));
    const hits = spec ? ctx.links.resolveBridged(spec) : [];
    if (hits.length) return { ...fnTarget(ctx, call, hits[0].id, hits[0].path), pkg: "shared Kotlin" };
  }
  if (root === "self") return null;
  if (parts.length === 2 && types[root]) return resolveTyped(ctx, path, call, types[root]); // a typed parameter (#7)
  if (locals.has(root)) return null; // a parameter or local: a callback passed in, or a value built here
  if (parts.length > 1 && BUILTINS.has(root) && !bindings.some((b) => b.name === root)) return null; // console.log, JSON.parse

  const binding = bindings.find((b) => b.name === root);
  // `crud.create_user()` after `from app import crud` / `import * as crud from "./crud"`: look inside that module
  // first, never at a same-named function in this file (a route called create_user calling crud.create_user).
  if (binding && parts.length === 2) {
    const specs = binding.imported === "*" || binding.imported === "default" ? [binding.spec] : [`${binding.spec}.${binding.imported}`, `${binding.spec}/${binding.imported}`];
    for (const spec of specs) {
      const key = ctx.links.importKeyOf(path, spec);
      const mod = key ? [...ctx.links.paths()].find((p) => moduleKey(p) === key) : undefined;
      if (!mod) continue;
      const ids = ctx.links.idsOf(mod).filter((id) => id.endsWith(`::${prop}`));
      if (ids.length === 1) return fnTarget(ctx, call, ids[0], mod);
      if (!ids.length) break;
    }
  }
  if (binding && !isRelative(binding.spec)) {
    const kind = boundaryOf(binding.spec);
    // a workspace package (resolves in the repo) or an external one
    const hits = ctx.links.resolve(path, parts.length === 1 ? (binding.imported === "default" || binding.imported === "*" ? root : binding.imported) : prop);
    if (hits.length === 1 && !kind) return fnTarget(ctx, call, hits[0].id, hits[0].path);
    if (kind) return { call, kind: "boundary", boundary: kind, pkg: binding.spec };
    // Other external libraries (react, lodash, a router) aren't worth a box; workspace packages resolve above.
    return null;
  }
  if (parts.length === 1) {
    if (GLOBAL_BOUNDARIES[root]) return { call, kind: "boundary", boundary: GLOBAL_BOUNDARIES[root] };
    const hits = ctx.links.resolve(path, root);
    if (hits.length === 1) return fnTarget(ctx, call, hits[0].id, hits[0].path);
    if (BUILTINS.has(root)) return null; // len(), parseInt(): only once nothing in the repo or an import claims the name
    // Capitalised names are constructors (`new TRPCError()`, `new ReadableStream()`): types, not unknown code.
    return /^[a-z_$][\w$]*$/.test(root) ? { call, kind: "unknown" } : null;
  }
  // obj.method(): only when obj is something we know, an import of a repo module or a class
  if (binding) {
    const hits = ctx.links.resolve(path, prop).filter((h) => h.path !== path || parts.length === 1);
    if (hits.length === 1) return fnTarget(ctx, call, hits[0].id, hits[0].path);
    // `supabase.from()` where supabase comes from a module that wraps a database client
    const key = [...ctx.links.paths()].find((p) => moduleKey(p) === ctx.links.importKeyOf(path, binding.spec));
    // ...but not a function the module defines (handleError.bind(), in a module that imports axios for a type)
    const isFn = !!key && (/^(bind|call|apply)$/.test(prop) || ctx.links.idsOf(key).some((id) => id.endsWith(`::${binding.imported === "default" ? root : binding.imported}`)));
    const wrapped = key && !isFn ? (ctx.facts.get(key)?.imports ?? []).map(boundaryOf).find(Boolean) : undefined;
    if (wrapped) return { call, kind: "boundary", boundary: wrapped, pkg: binding.spec };
    return null;
  }
  // `supabase.from()` inside the module that creates the client: a module-level value built from a boundary package
  if (/^[a-z_$][\w$]*$/.test(root)) {
    const kinds = (ff?.imports ?? []).map(boundaryOf).filter(Boolean) as Boundary[];
    if (kinds.length && new RegExp(`^(?:export\\s+)?(?:const|let|var)\\s+${root}\\b|^${root}\\s*=`, "m").test(source(ctx, path))) {
      return { call, kind: "boundary", boundary: kinds[0] };
    }
  }
  if (/^[A-Z]/.test(root) && parts.length === 2) {
    const hits = ctx.links.resolve(path, prop).filter((h) => h.fn.name.startsWith(root + "."));
    if (hits.length === 1) return fnTarget(ctx, call, hits[0].id, hits[0].path);
  }
  return null;
}

function fnTarget(ctx: Ctx, call: string, fid: string, path: string): Target {
  const app = appOf(ctx.apps, path);
  // Another workspace package is still this repo's code: follow it (the depth and budget keep flows bounded),
  // and say which package it's in. In monorepos like Documenso the logic lives in a shared lib package.
  if (app && app.name !== ctx.app && app.kind === "library" && ctx.app !== "") return { call, kind: "fn", pkg: app.name, fid, path };
  return { call, kind: "fn", fid, path };
}

const callsOf = (s: Step): string[] => ("calls" in s ? s.calls : []);
/** Whether a component does something, shows one that does, or reaches outside the code. */
const acts = (x: Expanded): boolean => {
  if (x.actions) return true;
  const out = (f: Expanded): boolean => {
    const walk = (steps: Step[]): boolean => steps.some((s) => ((s as Step & { targets?: Target[] }).targets ?? []).some((t) => t.kind === "boundary" || t.call.startsWith("<") || (!!t.flow && out(t.flow))) || bodiesOf(s).some(walk));
    return walk(f.steps);
  };
  return out(x);
};
const shownIn = (steps: Step[]): string[] => steps.flatMap((s) => [...callsOf(s).filter((c) => c.startsWith("<")), ...bodiesOf(s).flatMap(shownIn)]);
const bodiesOf = (s: Step): Step[][] => {
  switch (s.k) {
    case "if":
      return [s.then, ...(s.else ? [s.else] : [])];
    case "switch":
      return s.cases.map((c) => c.body);
    case "loop":
      return [s.body];
    case "try":
      return [s.body, ...(s.catch ? [s.catch.body] : []), ...(s.finally ? [s.finally] : [])];
    case "returnsFn":
      return [s.body];
    default:
      return [];
  }
};

function countLines(steps: Step[]): number {
  return steps.reduce((n, s) => n + 1 + bodiesOf(s).reduce((m, b) => m + countLines(b), 0), 0);
}

function expand(
  ctx: Ctx,
  fn: { fid?: string; path: string; name: string; start: number; end: number; module?: boolean },
  depth: number,
  ancestors: Set<string>,
  outer: Set<string> = new Set(), // locals of the enclosing function, for closures defined inside it
  within = 0, // components around this one
): Expanded | null {
  const src = source(ctx, fn.path);
  const flow = fn.module ? flowOfModule(fn.path, src, fn.name, fn.start, fn.end) : flowOf(fn.path, src, fn.name, fn.start, fn.end);
  if (!flow) return null;
  const row = fn.fid ? (ctx.fnRow.get(fn.fid) as { tests: string; gaps: string } | undefined) : undefined;
  const out: Expanded = {
    ...flow, fid: fn.fid, app: appOf(ctx.apps, fn.path)?.name ?? "", gaps: row ? JSON.parse(row.gaps) : [], tests: row ? JSON.parse(row.tests).length : 0,
    summary: fn.fid ? current(ctx.db, "summary", fn.fid)?.text : undefined,
  };
  // A block inside a function (a command's `case` in main()) takes the labels written for that function's lines.
  const labelFid =
    fn.fid ??
    (fn.module
      ? (ctx.db.prepare("SELECT id FROM functions WHERE path = ? AND start <= ? AND end >= ? ORDER BY end - start LIMIT 1").get(fn.path, fn.start, fn.end) as { id: string } | undefined)?.id
      : undefined);
  const labels = labelFid ? branchLabels(ctx.db, labelFid) : new Map<number, string>(); // decisions
  const stepLabels = labelFid ? branchLabels(ctx.db, labelFid, ["step"]) : new Map<number, string>(); // everything else
  ctx.budget -= countLines(flow.steps) + 1;
  if (fn.fid) ctx.seen.add(fn.fid);
  const inner = new Set(ancestors);
  if (fn.fid) inner.add(fn.fid);
  const locals = new Set([...outer, ...flow.locals]);

  // a screen's parts share the room there is, or the first would take it all and the rest go unseen
  const parts = new Map<string, Target>();
  if (ctx.components) for (const c of shownIn(flow.steps)) {
    const t = parts.has(c) ? null : resolveCall(ctx, fn.path, c.slice(1, -1), locals);
    if (t?.kind === "fn" && t.fid) parts.set(c, { ...t, call: c });
  }
  const left = new Set(parts.keys());
  // const save = () => …, in a component: what its taps run. A local's name says nothing elsewhere, so not followed there
  const handler = (name: string): Target | null => {
    const fid = ctx.components && flow.actions !== undefined && fn.fid ? `${fn.fid}.${name}` : null;
    return fid && ctx.fnRow.get(fid) ? { call: name, kind: "fn", fid, path: fn.path } : null;
  };
  /** What <Cart /> shows, when it's this repo's own and does something; null leaves it out. */
  const component = (c: string): Target | null => {
    const share = Math.max(1, left.size);
    left.delete(c);
    const t = parts.get(c);
    if (!t?.fid || ctx.drawn.has(t.fid)) return null;
    if (inner.has(t.fid) || ctx.seen.has(t.fid)) return { ...t, state: "repeat" };
    const row = ctx.db.prepare("SELECT name, path, start, end FROM functions WHERE id = ?").get(t.fid) as { name: string; path: string; start: number; end: number } | undefined;
    if (!row) return null;
    ctx.stats.followed = true;
    // the only part of a screen is the screen, whatever room is left
    if (within >= ctx.maxDepth || (ctx.budget <= 0 && share > 1)) {
      ctx.stats.collapsed++;
      return flowOf(row.path, source(ctx, row.path), row.name, row.start, row.end)?.actions ? { ...t, state: "collapsed" } : null;
    }
    // what it calls is as near to it as what the screen calls is to the screen: a screen is often only its parts
    const was = { budget: ctx.budget, seen: new Set(ctx.seen), stats: { ...ctx.stats, unknown: new Set(ctx.stats.unknown), boundaries: new Set(ctx.stats.boundaries) } };
    ctx.budget = Math.ceil(was.budget / share);
    const child = expand(ctx, { fid: t.fid, ...row }, 0, inner, new Set(), within + 1);
    ctx.budget += was.budget - Math.ceil(was.budget / share); // what it left, and what was kept for the others
    if (!child) return null;
    if (acts(child)) {
      ctx.stats.shown++;
      return { ...t, state: "expanded", flow: child };
    }
    ctx.budget = was.budget;
    ctx.seen = was.seen;
    ctx.stats = { ...was.stats, followed: true };
    const keep = (x: Expanded) => {
      if (x.fid) ctx.drawn.set(x.fid, { path: x.path, start: x.start, end: x.end });
      const walk = (steps: Step[]) => {
        for (const s of steps) {
          for (const y of (s as Step & { targets?: Target[] }).targets ?? []) if (y.flow) keep(y.flow);
          bodiesOf(s).forEach(walk);
        }
      };
      walk(x.steps);
    };
    keep(child);
    return null;
  };

  const visit = (steps: Step[]) => {
    for (const s of steps) {
      const targets: Target[] = [];
      for (const c of callsOf(s)) {
        if (c.startsWith("<")) {
          const t = component(c);
          if (t) targets.push(t);
          continue;
        }
        const own = s.k === "defines" ? handler(c) : null;
        if (own) ctx.stats.followed = true;
        const t = own ?? resolveCall(ctx, fn.path, c, locals, flow.types);
        if (!t) continue;
        if (t.kind === "unknown") ctx.stats.unknown.add(c);
        if (t.kind === "boundary") ctx.stats.boundaries.add(t.boundary!);
        if (t.kind === "fn" && t.fid) {
          if (inner.has(t.fid) || ctx.seen.has(t.fid)) t.state = "repeat";
          else if (depth < ctx.maxDepth && ctx.budget > 0) {
            const row = ctx.db.prepare("SELECT name, path, start, end FROM functions WHERE id = ?").get(t.fid) as { name: string; path: string; start: number; end: number } | undefined;
            // A function defined inside this one (a component's handler) sees this one's locals.
            const closure = fn.fid && t.fid.startsWith(fn.fid + ".") ? locals : new Set<string>();
            const kept = left.size ? Math.floor(ctx.budget / 2) : 0; // for the parts still to come
            ctx.budget -= kept;
            const child = row ? expand(ctx, { fid: t.fid, ...row }, depth + 1, inner, closure, within) : null;
            ctx.budget += kept;
            // a view inside a view that only draws (a background, confetti, an avatar): closed, so the screen's own
            // actions and sub-screens read first
            if (child && fn.fid && (out as any).view && child.view && !child.actions) {
              t.state = "collapsed";
              ctx.stats.collapsed++;
            } else if (child) {
              t.state = "expanded";
              t.flow = child;
              ctx.stats.shown++;
            } else t.state = "collapsed";
          } else {
            t.state = "collapsed";
            ctx.stats.collapsed++;
          }
        }
        targets.push(t);
      }
      if (targets.length) (s as Step & { targets?: Target[] }).targets = targets;
      if ("calls" in s && s.calls.some((c) => c.startsWith("<"))) s.calls = s.calls.filter((c) => !c.startsWith("<") || targets.some((t) => t.call === c));
      Object.defineProperty(s, "path", { value: fn.path, enumerable: false }); // for the health overlay
      // inferred; a one-line `if (x) throw …` has a decision and a step on the same line, so each kind keeps to its own
      const lab = s.k === "if" || s.k === "switch" ? labels.get(s.line) : stepLabels.get(s.line);
      if (lab) (s as Step & { label?: string }).label = lab;
      for (const b of bodiesOf(s)) visit(b);
    }
  };
  visit(out.steps);
  return out;
}

export interface FlowStart {
  app: string;
  kind: string;
  label: string;
  path: string;
  line: number;
  targetId: string | null;
  span: [number, number] | null;
  module: boolean;
}

export async function e2eFlow(repo: string, db: DB, start: FlowStart, maxDepth = 3, budget = 40): Promise<E2E | null> {
  await initParsers();
  return e2eFlowSync(repo, db, start, maxDepth, budget);
}

/** e2eFlow once the parsers are loaded (initParsers): for checks that run inside synchronous code. */
export function e2eFlowSync(repo: string, db: DB, start: FlowStart, maxDepth = 3, budget = 40, components = true): E2E | null {
  const { links, facts, apps } = loadLinks(repo, db);
  const ctx: Ctx = {
    repo, db, links, facts, apps, app: start.app, maxDepth, budget, seen: new Set(), components, drawn: new Map(), files: new Map(),
    fnRow: db.prepare("SELECT tests, gaps FROM functions WHERE id = ?"),
    stats: { shown: 0, collapsed: 0, followed: false, unknown: new Set(), boundaries: new Set() },
  };
  let fn: { fid?: string; path: string; name: string; start: number; end: number; module?: boolean } | null = null;
  if (start.targetId) {
    const r = db.prepare("SELECT name, path, start, end FROM functions WHERE id = ?").get(start.targetId) as { name: string; path: string; start: number; end: number } | undefined;
    if (r) fn = { fid: start.targetId, ...r };
  }
  if (!fn && start.span) fn = { path: start.path, name: start.label, start: start.span[0], end: start.span[1], module: start.module };
  if (!fn) return null;
  const root = expand(ctx, fn, 0, new Set());
  if (!root) return null;
  return {
    entry: { app: start.app, kind: start.kind, label: start.label, path: start.path, line: start.line },
    root,
    depth: maxDepth,
    shown: ctx.stats.shown,
    collapsed: ctx.stats.collapsed,
    unknown: [...ctx.stats.unknown].sort(),
    boundaries: [...ctx.stats.boundaries].sort(),
    drawn: [...ctx.drawn.values()],
    followed: ctx.stats.followed,
    overlay: new Overlay(repo, db),
  };
}

// ---------------------------------------------------------------- rendering

function health(f: Expanded): string {
  const parts = [`${f.path}:${f.start}`];
  if (f.fid) parts.push(f.tests ? `${f.tests} test file${f.tests === 1 ? "" : "s"}` : f.gaps.includes("no-tests") ? "no tests" : "internal");
  return parts.join(" · ");
}

function hooksFor(overlay?: Overlay): Parameters<typeof renderWith>[0] {
  const targetsOf = (s: Step) => (s as Step & { targets?: Target[] }).targets ?? [];
  const pathOf = (s: Step) => (s as Step & { path?: string }).path;
  const self = {
    label(s: Step, call: string) {
      const t = targetsOf(s).find((x) => x.call === call);
      const name = callName(call);
      if (!t) return name;
      if (t.kind === "boundary") return `${name} ⇢ ${t.boundary}`;
      if (t.kind === "package") return `${name} → ${t.pkg}`;
      if (t.kind === "unknown") return `?${name}`;
      return `${t.state === "expanded" ? "▾" : t.state === "repeat" ? "↺" : "▸"} ${name}${t.pkg ? ` · ${t.pkg}` : ""}`;
    },
    open(s: Step) {
      return targetsOf(s).some((t) => t.state === "expanded");
    },
    suffix(s: Step) {
      const health = overlay && pathOf(s) ? overlay.stepMarks(pathOf(s)!, s) : "";
      if (s.k === "do") return health; // a do-line already shows every call with its mark
      const shown = targetsOf(s).filter((t) => t.state !== "expanded").map((t) => self.label(s, t.call));
      return (shown.length ? `   ${shown.join("  ")}` : "") + health;
    },
    cond(s: Step) {
      const label = (s as Step & { label?: string }).label;
      return label ? `   “${label}”` : "";
    },
    arm(s: Step, which: number | "then" | "else") {
      return overlay && pathOf(s) ? overlay.armMark(pathOf(s)!, s, which) : "";
    },
    children(s: Step, prefix: string): string[] {
      const out: string[] = [];
      const expanded = targetsOf(s).filter((t) => t.state === "expanded" && t.flow);
      expanded.forEach((t, i) => {
        const last = i === expanded.length - 1;
        const f = t.flow!;
        out.push(`${prefix}${last ? "└" : "├"}▾ ${f.name}()  ${health(f)}${f.summary ? `  “${f.summary.length > 70 ? f.summary.slice(0, 69) + "…" : f.summary}”` : ""}`);
        out.push(...renderWith(self, f.steps, prefix + (last ? "   " : "│  ")));
      });
      return out;
    },
  };
  return self;
}

/** Plain-statement lines get health marks too: render them through the suffix hook. */

export function renderE2E(e: E2E): string {
  const head =
    e.entry.kind === "function"
      ? `${e.root.name}()`
      : e.root.fid
        ? `${e.entry.label} → ${e.root.name}()`
        : e.entry.label; // handled right where it's registered: the entry is the whole story
  const lines = [`${head}   ${health(e.root)}`];
  if (e.root.summary) lines.push(`“${e.root.summary}” (inferred)`);
  if (e.overlay) {
    const note = (f: Expanded) => {
      e.overlay!.noteDecisions(f.path, f.steps);
      const walk = (steps: Step[]) => {
        for (const s of steps) {
          for (const t of (s as Step & { targets?: Target[] }).targets ?? []) if (t.flow) note(t.flow);
          for (const b of bodiesOf(s)) walk(b);
        }
      };
      walk(f.steps);
    };
    note(e.root);
  }
  lines.push(...renderWith(hooksFor(e.overlay), e.root.steps));
  const notes = e.depth ? [`${e.shown} call${e.shown === 1 ? "" : "s"} expanded (depth ${e.depth})`] : [];
  if (e.collapsed) notes.push(`${e.collapsed} collapsed (▸; --depth to open)`);
  if (e.boundaries.length) notes.push(`leaves the code: ${e.boundaries.join(", ")}`);
  if (e.unknown.length) notes.push(`${e.unknown.length} unresolved (?): ${e.unknown.slice(0, 6).join(", ")}${e.unknown.length > 6 ? ", …" : ""}`);
  if (notes.length) lines.push("", notes.join(" · "));
  const o = e.overlay?.stats;
  if (o) {
    const h: string[] = [];
    if (!o.coverage) h.push("no coverage report: untested branches unknown");
    else if (o.untestedBranches || o.untestedLines) h.push(`${o.untestedBranches} untested branch${o.untestedBranches === 1 ? "" : "es"}, ${o.untestedLines} untested line${o.untestedLines === 1 ? "" : "s"}`);
    else h.push("every branch shown is tested");
    if (o.unnoticed) h.push(`${o.unnoticed} decision${o.unnoticed === 1 ? "" : "s"} no test would miss`);
    if (o.changed) h.push(`${o.changed} changed on this branch`);
    if (o.fixed) h.push(`${o.fixed} last touched by a fix`);
    lines.push(...(notes.length ? [] : [""]), h.join(" · "));
  }
  return lines.join("\n");
}
