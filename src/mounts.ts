/**
 * The URL an entry point really answers on (#59). A route is written relative to the router it's on, and routers
 * are mounted under prefixes elsewhere:
 *
 *   FastAPI   router = APIRouter(prefix="/items") · api_router.include_router(items.router) ·
 *             app.include_router(api_router, prefix=settings.API_V1_STR)        → /api/v1/items/{id}
 *   Flask     Blueprint("x", __name__, url_prefix="/x") · app.register_blueprint(bp, url_prefix="/api")
 *   Express   const r = express.Router() · app.use("/api", r)
 *   Hono      const app = new Hono().basePath("/api") · app.route("/users", users)
 *
 * Read from the source text: which router a route is on, each router's own prefix, and where routers are mounted,
 * following imports between files. A prefix written as an expression (settings.API_V1_STR) is looked up as a
 * string constant of that name. Labels stay as they are (charts and journeys are keyed by them); the URL is kept
 * beside them.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Entry } from "./entries.ts";
import { moduleKey, type LinkIndex } from "./links.ts";
import type { FileFacts } from "./parse.ts";

interface Mount {
  parent: string; // node id: path#var
  child: string; // node id
  prefix: string;
}

const strOf = (s: string) => /^\s*[rbuf]*(['"`])([^'"`]*)\1\s*$/i.exec(s)?.[2] ?? null;

export function entryUrls(repo: string, facts: Map<string, FileFacts>, links: LinkIndex, entries: Entry[]): Map<Entry, string> {
  const out = new Map<Entry, string>();
  const routes = entries.filter((e) => e.kind === "route" && /^[A-Z|]+ \//.test(e.label));
  if (!routes.length) return out;
  const src = new Map<string, string>();
  const read = (p: string) => {
    if (!src.has(p)) {
      try {
        src.set(p, readFileSync(join(repo, p), "utf8"));
      } catch {
        src.set(p, "");
      }
    }
    return src.get(p)!;
  };
  const byKey = new Map<string, string>();
  for (const p of facts.keys()) byKey.set(moduleKey(p), p);

  // constants a prefix may name: API_V1_STR: str = "/api/v1", export const API_PREFIX = "/api"
  const constCache = new Map<string, string | null>();
  const constant = (name: string): string | null => {
    if (constCache.has(name)) return constCache.get(name)!;
    const re = new RegExp(`\\b${name}\\s*(?::[^=\\n]+)?=\\s*[rbuf]*(['"\`])([^'"\`\\n]*)\\1`);
    const vals = new Set<string>();
    for (const [p, ff] of facts) {
      if (ff.isTest) continue;
      const t = read(p);
      if (!t.includes(name)) continue;
      const m = re.exec(t);
      if (m) vals.add(m[2]);
    }
    const v = vals.size === 1 ? [...vals][0] : null;
    constCache.set(name, v);
    return v;
  };
  const value = (expr: string | undefined): string => {
    if (!expr) return "";
    const s = strOf(expr);
    if (s !== null) {
      // f"{settings.API_V1_STR}/x" or `${API}/x`
      return s.replace(/\$?\{([\w.]+)\}/g, (_, x: string) => constant(x.split(".").at(-1)!) ?? "");
    }
    const name = expr.trim().split(".").at(-1)!;
    return /^\w+$/.test(name) ? (constant(name) ?? "") : "";
  };
  const kw = (args: string, key: string) => new RegExp(`\\b${key}\\s*=\\s*([^,)]+)`).exec(args)?.[1];

  // the variable a call chain is assigned to: walk up from a `.route(…)` line to `const x = new Hono()`
  const chainHead = (lines: string[], i: number): string | null => {
    const indent = (l: string) => /^\s*/.exec(l)![0].length;
    const here = indent(lines[i] ?? "");
    for (let j = i; j >= Math.max(0, i - 400); j--) {
      const l = lines[j];
      if (!l.trim()) continue;
      const m = /(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=/.exec(l);
      // the chain's own line, or a shallower one that starts it; a shallower line that doesn't is another statement
      if (m && (j === i || indent(l) < here)) return m[1];
      if (j < i && indent(l) < here) return null;
    }
    return null;
  };

  // a reference in `path` (`items.router`, `usersRoute`) to the router node it names
  const nodeOf = (path: string, ref: string): string | null => {
    const ff = facts.get(path);
    const [head, ...rest] = ref.split(".");
    const local = new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)?\\s*${head}\\s*(?::[^=]+)?=`, "m");
    if (!rest.length && local.test(read(path))) return `${path}#${head}`;
    const b = ff?.bindings.find((x) => x.name === head);
    if (!b) return null;
    const file = (spec: string) => {
      const k = links.importKeyOf(path, spec);
      return k ? (byKey.get(k) ?? null) : null;
    };
    if (b.imported === "*") {
      // import x as items · from app.api.routes import items (a submodule) · import * as items from "./items"
      const p = file(b.spec);
      return p && rest.length ? `${p}#${rest[0]}` : null;
    }
    const sub = ff?.lang === "python" ? file(`${b.spec}.${b.imported}`) : null;
    if (sub && rest.length) return `${sub}#${rest[0]}`; // from app.api.routes import items; items.router
    const p = file(b.spec);
    if (!p) return null;
    if (b.imported === "default") {
      const t = read(p);
      const d = /export\s+default\s+(\w+)\s*;?\s*$/m.exec(t)?.[1] ?? /module\.exports\s*=\s*(\w+)/.exec(t)?.[1];
      return d ? `${p}#${d}` : null;
    }
    return `${p}#${b.imported}`;
  };

  const own = new Map<string, string>(); // a router's own prefix
  const mounts: Mount[] = [];
  for (const [p, ff] of facts) {
    if (ff.isTest) continue;
    const t = read(p);
    if (ff.lang === "python") {
      if (!/APIRouter|include_router|Blueprint|register_blueprint/.test(t)) continue;
      for (const m of t.matchAll(/^(\w+)\s*(?::[^=\n]+)?=\s*(?:\w+\.)?(APIRouter|Blueprint)\(([^)]*)\)/gm)) own.set(`${p}#${m[1]}`, value(kw(m[3], m[2] === "Blueprint" ? "url_prefix" : "prefix")));
      for (const m of t.matchAll(/(\w+)\.(include_router|register_blueprint)\(\s*([\w.]+)\s*(?:,([^)]*))?\)/g)) {
        const child = nodeOf(p, m[3]);
        if (child) mounts.push({ parent: `${p}#${m[1]}`, child, prefix: value(kw(m[4] ?? "", m[2] === "register_blueprint" ? "url_prefix" : "prefix")) });
      }
    } else {
      if (!/\.(use|route|basePath)\(|Router\(/.test(t)) continue;
      for (const m of t.matchAll(/(?:const|let|var)\s+(\w+)\s*(?::[^=]+)?=\s*new\s+Hono[^\n]*?\.basePath\(\s*(['"`][^'"`]*['"`])/g)) own.set(`${p}#${m[1]}`, value(m[2]));
      const lines = t.split("\n");
      lines.forEach((line, i) => {
        for (const m of line.matchAll(/(\w+)?\s*\.(use|route)\(\s*(['"`][^'"`]*['"`])\s*,\s*([\w.]+)\s*\)/g)) {
          // `app.route("/x", sub)`, or a chain: `export const auth = new Hono()\n  .route("/", session)`
          const parent = m[1] && !/^(new|await|return)$/.test(m[1]) ? m[1] : chainHead(lines, i);
          const child = parent ? nodeOf(p, m[4]) : null;
          if (parent && child) mounts.push({ parent: `${p}#${parent}`, child, prefix: value(m[3]) });
        }
      });
    }
  }

  // full prefix of a router: its parent's, the mount's, its own
  const parentOf = new Map<string, Mount>();
  for (const m of mounts) if (!parentOf.has(m.child)) parentOf.set(m.child, m);
  const full = (node: string, seen = new Set<string>()): string => {
    if (seen.has(node)) return "";
    seen.add(node);
    const m = parentOf.get(node);
    return (m ? full(m.parent, seen) + m.prefix : "") + (own.get(node) ?? "");
  };
  // "/items" + "/" is "/items/" (FastAPI keeps the slash); "/api" + "/users/{id}" is "/api/users/{id}"
  const join2 = (a: string, b: string) => (a.replace(/\/+$/, "") + "/" + b.replace(/^\/+/, "")).replace(/\/{2,}/g, "/");

  for (const e of routes) {
    const lines = read(e.path).split("\n");
    // the router the route is on. Python: `@router.get(` on one of the decorator lines above the def. JavaScript:
    // `users.get("/x", …)` on the entry's own line, or the chain the line belongs to (`const r = new Hono().get(…)`);
    // never a later line, where `c.get("session")` inside the handler would look like one.
    let on: string | undefined;
    if (e.path.endsWith(".py")) {
      for (let i = e.line - 1; i < Math.min(lines.length, e.line + 6) && !on && !/^\s*(async\s+)?def\s/.test(lines[i]); i++) {
        on = /^\s*@(\w+)\.(?:get|post|put|patch|delete|head|options|route|api_route|websocket)\(/.exec(lines[i])?.[1];
      }
    } else {
      const line = lines[e.line - 1] ?? "";
      on = /(\w+)\s*\.\s*(?:get|post|put|patch|delete|del|all|options|head|on|use|route)\(\s*['"`]/.exec(line)?.[1];
      if (!on || /^(new|await|return)$/.test(on)) on = chainHead(lines, e.line - 1) ?? undefined;
    }
    if (!on) continue;
    const prefix = full(`${e.path}#${on}`);
    if (!prefix) continue;
    const [verb, ...rest] = e.label.split(" ");
    out.set(e, `${verb} ${join2(prefix, rest.join(" "))}`);
  }
  return out;
}
