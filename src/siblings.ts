/**
 * Classes of a kind, side by side (#45): what each one does when the same thing happens.
 *
 * A base class often leaves a method empty for its subclasses to fill in: `onDisconnect() {}`, `def on_delete(self):
 * pass`. When most of its direct subclasses do and one doesn't, that one ignores the event without a word. No test
 * fails and coverage is full, because the code that's wrong isn't there.
 *
 * Only empty methods count: leaving out one that does something is how inheritance is meant to work. A class whose
 * event really doesn't matter is fine, so these are candidates, with the siblings named for someone to judge.
 */

import type { FileFacts, TypeFact } from "./parse.ts";
import { UserError, type DB } from "./store.ts";

export interface Cell {
  path: string;
  start: number;
  end: number;
}

export interface Family {
  base: string;
  path: string;
  line: number;
  members: { name: string; path: string; line: number }[]; // direct subclasses that can be made themselves
  hooks: { name: string; empty: boolean; by: (Cell | null)[] }[]; // one cell per member; null: not handled
}

export interface MissingHook {
  type: string;
  path: string;
  line: number;
  base: string;
  hook: string;
  siblings: { name: string; path: string; line: number }[]; // the ones that handle it
  of: number; // siblings compared, this one included
}

interface Found extends TypeFact {
  path: string;
}

const short = (name: string) => name.split(".").at(-1)!;

/** Every base class in the repo with two or more direct subclasses, and which of its methods each one defines. */
export function families(db: DB): Family[] {
  const types: Found[] = [];
  const methods = new Map<string, Map<string, Cell>>(); // path::Type → its own methods
  for (const row of db.prepare("SELECT path, facts FROM file_cache ORDER BY path").all() as { path: string; facts: string }[]) {
    const ff = JSON.parse(row.facts) as FileFacts;
    if (ff.isTest || !ff.types?.length) continue;
    for (const t of ff.types) types.push({ ...t, path: row.path });
    for (const f of ff.functions) {
      const at = f.name.lastIndexOf(".");
      if (at < 0) continue;
      const key = `${row.path}::${f.name.slice(0, at)}`;
      if (!methods.has(key)) methods.set(key, new Map());
      const own = methods.get(key)!;
      const name = f.name.slice(at + 1);
      if (!own.has(name)) own.set(name, { path: row.path, start: f.start, end: f.end });
    }
  }
  const named = new Map<string, Found[]>();
  for (const t of types) named.set(short(t.name), [...(named.get(short(t.name)) ?? []), t]);
  const children = new Map<Found, Found[]>();
  for (const t of types) {
    for (const s of t.supers) {
      // a name two types share isn't guessed at, unless one of them is in the same file
      const all = (named.get(s) ?? []).filter((x) => x !== t);
      const here = all.filter((x) => x.path === t.path);
      const base = all.length === 1 ? all[0] : here.length === 1 ? here[0] : null;
      if (base) children.set(base, [...(children.get(base) ?? []), t]);
    }
  }
  const out: Family[] = [];
  for (const [base, kids] of children) {
    const members = kids.filter((k) => !k.abstract && !children.has(k));
    if (members.length < 2) continue;
    const own = methods.get(`${base.path}::${base.name}`) ?? new Map<string, Cell>();
    const of = members.map((m) => methods.get(`${m.path}::${m.name}`) ?? new Map<string, Cell>());
    const hooks = [...new Set([...base.hooks, ...own.keys()])]
      .map((name) => ({ name, empty: base.hooks.includes(name), by: of.map((m) => m.get(name) ?? null) }))
      .filter((h) => h.by.some(Boolean));
    if (hooks.length) out.push({ base: base.name, path: base.path, line: base.line, members: members.map(({ name, path, line }) => ({ name, path, line })), hooks });
  }
  return out.sort((a, b) => b.members.length - a.members.length || a.base.localeCompare(b.base));
}

/** Classes that leave an empty method empty where at least two thirds of their siblings, and two or more, fill it in. */
export function missingHooks(db: DB, prefix = ""): MissingHook[] {
  const out: MissingHook[] = [];
  for (const f of families(db)) {
    for (const h of f.hooks) {
      const have = f.members.filter((_, i) => h.by[i]);
      if (!h.empty || have.length < 2 || have.length === f.members.length || have.length / f.members.length < 2 / 3) continue;
      f.members.forEach((m, i) => {
        if (h.by[i] || !m.path.startsWith(prefix)) return;
        out.push({ type: m.name, path: m.path, line: m.line, base: f.base, hook: h.name, siblings: f.members.flatMap((s, j) => (h.by[j] ? [{ name: s.name, path: h.by[j]!.path, line: h.by[j]!.start }] : [])), of: f.members.length });
      });
    }
  }
  return out;
}

export function renderMissingHooks(ms: MissingHook[], limit = 30): string {
  if (!ms.length) return "No class leaves out something most classes like it handle.";
  const out = [`${ms.length} class${ms.length === 1 ? " leaves" : "es leave"} out something most classes like ${ms.length === 1 ? "it" : "them"} handle (candidates: it may not matter there):`, ""];
  for (const m of ms.slice(0, limit)) {
    out.push(`  ${m.type}  ${m.path}:${m.line}`);
    out.push(`    no ${m.hook}(), which ${m.base} leaves empty; ${m.siblings.length} of ${m.of} have it (${m.siblings.slice(0, 3).map((s) => `${s.name}:${s.line}`).join(", ")}${m.siblings.length > 3 ? ", …" : ""})`);
  }
  if (ms.length > limit) out.push(`  … ${ms.length - limit} more`);
  return out.join("\n");
}

/** One base class as a table: a row per method, a column per subclass. With no name, the base classes there are. */
export function renderFamily(all: Family[], name?: string, limit = 30): string {
  if (!name) {
    if (!all.length) return "No class in this repo has two or more subclasses here.";
    const w = Math.min(Math.max(...all.slice(0, limit).map((f) => f.base.length)), 40);
    return [...all.slice(0, limit).map((f) => `${f.base.padEnd(w)}  ${String(f.members.length).padStart(3)} classes  ${f.path}:${f.line}`), ...(all.length > limit ? [`… ${all.length - limit} more`] : []), "", "cis siblings <name> puts one side by side."].join("\n");
  }
  const found = all.filter((f) => f.base === name || short(f.base) === name || f.members.some((m) => m.name === name || short(m.name) === name));
  if (!found.length) throw new UserError(`no base class or subclass called '${name}' with siblings in this repo; \`cis siblings\` lists them`);
  return found
    .map((f) => {
      const w = Math.max(...f.hooks.map((h) => h.name.length + 2));
      const lines = [`${f.base}  ${f.path}:${f.line}`, ""];
      f.members.forEach((m, i) => lines.push(`  ${String(i + 1).padStart(2)}  ${m.name}  ${m.path}:${m.line}`));
      lines.push("", `  ${"".padEnd(w)}  ${f.members.map((_, i) => String(i + 1).padStart(4)).join(" ")}`);
      for (const h of f.hooks) lines.push(`  ${`${h.name}()`.padEnd(w)}  ${h.by.map((c) => (c ? String(c.start) : h.empty ? "✗" : "·").padStart(4)).join(" ")}`);
      lines.push("", "A number is the line it's defined on. ✗: not handled, the base does nothing. ·: inherits what the base does.");
      return lines.join("\n");
    })
    .join("\n\n");
}
