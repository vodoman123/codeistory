/**
 * Sibling endpoints missing a guard the others have (#45). `read_item`, `update_item` and `delete_item` all check
 * the caller owns the item; a fourth item endpoint that doesn't is most likely a hole.
 *
 * An entry's guards, from code:
 *   - how it's declared: the tRPC procedure it's built on (authenticatedProcedure vs procedure), Graphene
 *     `permissions = (…)`, FastAPI dependencies (a CurrentUser parameter, Depends(get_current_active_superuser)),
 *     middleware passed to an Express/Hono route
 *   - the checks its flow makes near the top: calls to assert…/check…/require…/verify…/ensure…/authorize… functions
 *   - what it refuses with: 401 / 403 / forbidden / unauthorized
 * Siblings are entries in the same folder (a router, a mutations package) or the same file. A guard that at least
 * three quarters of three or more siblings have, and this one doesn't, is a candidate: a public endpoint among
 * private ones is sometimes intended, so the siblings are named for a reviewer to judge.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { e2eFlowSync, type Expanded, type FlowStart } from "./e2e.ts";
import type { Step } from "./flow.ts";
import type { DB } from "./store.ts";

// camelCase or snake_case check names (assertCanEdit, check_permissions), and anything about permissions; not
// Python's isinstance/hasattr, which the camelCase boundary rules out
const CHECK_CALL = /^(assert|check|require|verify|ensure|authori[sz]e|can|has|is)[A-Z]\w*$|^(assert|check|require|verify|ensure|authori[sz]e)_\w+$|[Pp]ermission|[Aa]uthori[sz]/;
const REFUSAL = /\b(40[13])\b|FORBIDDEN|UNAUTHORI[SZ]ED|PermissionDenied|Forbidden|Unauthori[sz]ed|NOT_ENOUGH_PERMISSIONS|Not enough permissions/;

export interface MissingGuard {
  entry: string;
  path: string;
  line: number;
  guard: string; // in words
  siblings: string[]; // the ones that have it
  of: number; // how many siblings in all
}

function source(repo: string, path: string, cache: Map<string, string[]>): string[] {
  if (!cache.has(path)) {
    try {
      cache.set(path, readFileSync(join(repo, path), "utf8").split("\n"));
    } catch {
      cache.set(path, []);
    }
  }
  return cache.get(path)!;
}

/** A Python class's text and its base classes' found in the repo, up to three levels. */
function classChain(repo: string, db: DB, path: string, start: number, files: Map<string, string[]>, depth = 3): string[] {
  const lines = source(repo, path, files);
  if (!lines[start] || !/^class\s/.test(lines[start])) return [];
  let end = start + 1;
  while (end < lines.length && (!/^\S/.test(lines[end]) || /^\)/.test(lines[end]))) end++;
  const out = [lines.slice(start, end).join("\n")];
  if (depth === 0) return out;
  const bases = /^class\s+\w+\s*\(([^)]*)\)/.exec(lines.slice(start, start + 5).join(" "))?.[1] ?? "";
  const find = db.prepare("SELECT path FROM functions WHERE name LIKE ? LIMIT 1");
  for (const b of bases.split(",").map((x) => x.trim().split(".").at(-1)!).filter((x) => /^\w+$/.test(x))) {
    const at = (find.get(`${b}.%`) as { path: string } | undefined)?.path;
    if (!at) continue;
    const bl = source(repo, at, files);
    const i = bl.findIndex((l) => new RegExp(`^class\\s+${b}\\b`).test(l));
    if (i >= 0) out.push(...classChain(repo, db, at, i, files, depth - 1));
  }
  return out;
}

/** An entry's guards, as comparable tokens. */
export function guardsOf(repo: string, db: DB, e: FlowStart, files: Map<string, string[]> = new Map()): Set<string> {
  const out = new Set<string>();
  const lines = source(repo, e.path, files);
  // declaration: a tRPC procedure base, looked for on the entry's line and the few above it (the chain's start)
  for (let i = Math.max(0, e.line - 8); i < Math.min(lines.length, e.line + 1); i++) {
    for (const m of lines[i].matchAll(/\b(\w*[pP]rocedure)\b/g)) out.add(`declared on ${m[1]}`);
  }
  // Graphene: permissions on the mutation class, and checks anywhere in it or the classes it extends (a check in
  // a base class's perform_mutation, reached through super(), guards it as well)
  if (e.path.endsWith(".py")) {
    let start = e.line - 1;
    while (start > 0 && !/^class\s/.test(lines[start])) start--;
    classChain(repo, db, e.path, start, files).forEach((cls, depth) => {
      for (const m of cls.matchAll(/permissions\s*=\s*\(([^)]*)\)/g)) for (const p of m[1].split(",").map((x) => x.trim()).filter(Boolean)) out.add(`permission ${p.split(".").at(-1)}`);
      // calls in a base class count (reached through super()); a base's generic check_permissions doesn't: every
      // mutation has it, and only an override of its own says this one checks in code
      for (const m of cls.matchAll(/\b(?:cls|self|super\(\))\.(check_\w*permissions?\w*|has_perms?)\(/g)) out.add(`calls ${m[1]}`);
      if (depth === 0 && /def check_permissions\b/.test(cls)) out.add("~refuses");
    });
    // FastAPI: dependencies and auth-typed parameters on the route function
    const fnLines = lines.slice(Math.max(0, e.line - 3), e.line + 6).join(" ");
    for (const m of fnLines.matchAll(/Depends\(\s*([\w.]+)\s*\)/g)) out.add(`depends on ${m[1].split(".").at(-1)}`);
    for (const m of fnLines.matchAll(/\w+\s*:\s*(CurrentUser|CurrentSuperuser|AdminUser|\w*User\b)/g)) out.add(`requires ${m[1]}`);
  }
  // Express/Hono middleware: identifiers between the path and the handler on the registration line
  const reg = lines[e.line - 1] ?? "";
  const mw = /\.(get|post|put|patch|delete|all)\(\s*['"`][^'"`]*['"`]\s*,\s*([\w\s,.]+?),\s*(?:async\s*)?(?:\(|function|\w+\s*=>)/.exec(reg);
  if (mw) for (const m of mw[2].split(",").map((x) => x.trim()).filter((x) => /^[\w.]+$/.test(x))) out.add(`middleware ${m}`);
  // the flow: checks near the top (two calls deep), and refusals
  let flow;
  try {
    flow = e2eFlowSync(repo, db, e, 2, 60);
  } catch {
    flow = null;
  }
  const visit = (x: Expanded, depth: number) => {
    const walk = (steps: Step[]) => {
      for (const s of steps) {
        for (const c of "calls" in s ? s.calls : []) {
          const name = c.split(".").at(-1)!;
          // an exception class raised (PermissionDenied) is how a check ends, not a check
          if (CHECK_CALL.test(name) && !/^(is|has|can)$/i.test(name) && !/^[A-Z]\w*(Denied|Error|Exception)$/.test(name)) out.add(`calls ${name}`);
        }
        // a refusal is how a check ends: not compared, but it means the entry guards itself in code
        if ((s.k === "throw" || s.k === "return") && REFUSAL.test(s.value)) out.add("~refuses");
        for (const t of (s as any).targets ?? []) if (t.flow && depth < 2) visit(t.flow, depth + 1);
        for (const b of s.k === "if" ? [s.then, s.else ?? []] : s.k === "try" ? [s.body, s.catch?.body ?? []] : s.k === "loop" ? [s.body] : s.k === "switch" ? s.cases.map((c) => c.body) : []) walk(b);
      }
    };
    walk(x.steps);
  };
  if (flow) visit(flow.root, 0);
  // it takes a token from the request (a signing or invite link): guarded by the token, not a login
  const body = lines.slice(Math.max(0, e.line - 1), Math.min(lines.length, e.line + 30)).join("\n");
  if (/\b(token|accessToken|access_token)\b/.test(body)) out.add("~token");
  return out;
}

/** Entries missing a guard most of their siblings have. */
export function missingGuards(repo: string, db: DB, opts: { app?: string } = {}): MissingGuard[] {
  const rows = (opts.app ? db.prepare("SELECT * FROM entries WHERE app = ?").all(opts.app) : db.prepare("SELECT * FROM entries").all()) as any[];
  const entries: FlowStart[] = rows
    .filter((r) => r.kind === "route" || r.kind === "procedure")
    .map((r) => ({ app: r.app, kind: r.kind, label: r.label, path: r.path, line: r.line, targetId: r.target_id, span: r.span_start ? [r.span_start, r.span_end] : null, module: !!r.module }));
  // siblings: the same file when it holds several entries, else the same folder
  const byFile = new Map<string, FlowStart[]>();
  for (const e of entries) byFile.set(e.path, [...(byFile.get(e.path) ?? []), e]);
  const groups = new Map<string, FlowStart[]>();
  for (const e of entries) {
    const key = (byFile.get(e.path)?.length ?? 0) >= 3 ? e.path : dirname(e.path);
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const files = new Map<string, string[]>();
  const out: MissingGuard[] = [];
  for (const [, sibs] of groups) {
    if (sibs.length < 3) continue;
    const guards = sibs.map((e) => guardsOf(repo, db, e, files));
    const count = new Map<string, number>();
    for (const g of guards) for (const t of g) if (!t.startsWith("~")) count.set(t, (count.get(t) ?? 0) + 1);
    // declared on different procedure bases: compare against the commonest base only
    sibs.forEach((e, i) => {
      for (const [t, n] of count) {
        if (guards[i].has(t)) continue;
        // the same kind of guard with another value (MANAGE_GIFT_CARD where siblings need MANAGE_SETTINGS) is a guard
        const kind = t.slice(0, t.lastIndexOf(" "));
        // (not a procedure base: publicProcedure where siblings use authenticatedProcedure is the finding itself)
        if (kind !== "calls" && kind !== "declared on" && [...guards[i]].some((x) => x.startsWith(`${kind} `))) continue;
        // checks permissions in code (a check_permissions override) instead of declaring them
        if (guards[i].has("~refuses") && /permission/i.test(t)) continue;
        if (n < 3 || n / sibs.length < 0.75) continue;
        // a different base (publicProcedure among authenticatedProcedure) is the finding itself; other bases aren't
        if (t.startsWith("declared on") && ![...guards[i]].some((x) => x.startsWith("declared on"))) continue;
        // declared without the siblings' login, but checks a token or refuses (401/403) itself: guarded in code
        if (t.startsWith("declared on") && (guards[i].has("~token") || guards[i].has("~refuses"))) continue;
        out.push({ entry: e.label, path: e.path, line: e.line, guard: t, siblings: sibs.filter((_, j) => guards[j].has(t)).map((s) => s.label), of: sibs.length });
      }
    });
  }
  return out;
}

export function renderMissingGuards(ms: MissingGuard[], limit = 30): string {
  if (!ms.length) return "No endpoint lacks a guard its siblings have.";
  const out = [`${ms.length} endpoint${ms.length === 1 ? "" : "s"} missing a guard most of their siblings have (candidates: a public endpoint among private ones can be intended):`, ""];
  for (const m of ms.slice(0, limit)) {
    out.push(`  ${m.entry}  ${m.path}:${m.line}`);
    out.push(`    no "${m.guard}"; ${m.siblings.length} of its ${m.of} siblings have it (${m.siblings.slice(0, 3).join(", ")}${m.siblings.length > 3 ? ", …" : ""})`);
  }
  if (ms.length > limit) out.push(`  … ${ms.length - limit} more`);
  return out.join("\n");
}
