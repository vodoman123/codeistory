/**
 * What a change does to stored data: tables made, altered, dropped, copied or cleared. It's the part that can't be undone by
 * putting the old code back, and it shows on no screen. Read from the SQL in the code, before and after (in a string or a
 * .sql file), and from a Prisma schema. What a library's own calls do to a database isn't read.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appFiles } from "./beforeafter.ts";
import * as gitlog from "./gitlog.ts";
import { isSourcePath } from "./parse.ts";

export interface StoredChange {
  what: string; // "A new table, answers: question_id, words, answered_at"
  existing: boolean; // it changes or removes what's already stored
  path: string;
  at: number;
}

const ASIDE = /(^|\/)(seeds?|fixtures?|mocks?|examples?|vendor|dist|build|node_modules)\/|(^|\/)seed\./;
const NAME = String.raw`(?:(?:"[^"\n]+"|\x60[^\x60\n]+\x60|\[[^\]\n]+\]|\w+)\.)?(?:"([^"\n]+)"|\x60([^\x60\n]+)\x60|\[([^\]\n]+)\]|(\w+))`;
const VERBS: { re: RegExp; kind: "create" | "alter" | "drop" | "copy" | "delete" | "truncate" | "update" }[] = [
  { re: new RegExp(String.raw`\bCREATE\s+(?:UNLOGGED\s+)?TABLE\s+(IF\s+NOT\s+EXISTS\s+)?${NAME}`, "g"), kind: "create" },
  { re: new RegExp(String.raw`\bALTER\s+TABLE\s+(IF\s+EXISTS\s+)?(?:ONLY\s+)?${NAME}`, "g"), kind: "alter" },
  { re: new RegExp(String.raw`\bDROP\s+TABLE\s+(IF\s+EXISTS\s+)?${NAME}`, "g"), kind: "drop" },
  { re: new RegExp(String.raw`\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+()${NAME}\s*(?:\([^)]*\)\s*)?SELECT\b`, "g"), kind: "copy" },
  { re: new RegExp(String.raw`\bTRUNCATE\s+(?:TABLE\s+)?()${NAME}`, "g"), kind: "truncate" },
];
// in a migration only: elsewhere these are what the app does all day
const MOVES: typeof VERBS = [
  { re: new RegExp(String.raw`\bDELETE\s+FROM\s+()${NAME}`, "g"), kind: "delete" },
  { re: new RegExp(String.raw`\bUPDATE\s+()${NAME}\s+SET\b`, "g"), kind: "update" },
];
const MIGRATION = /(^|\/)(migrations?|migrate|alembic)\/|\.sql$/i;

interface Statement {
  kind: (typeof VERBS)[number]["kind"];
  table: string;
  text: string; // to its end, on one line
  soft: boolean; // IF NOT EXISTS
  at: number;
}

/** From an opening bracket to the one that closes it. */
function bracketed(t: string, from: number): string | null {
  let deep = 0;
  for (let i = from; i < t.length && i < from + 20_000; i++) {
    if (t[i] === "(") deep++;
    else if (t[i] === ")" && !--deep) return t.slice(from + 1, i);
  }
  return null;
}
const oneLine = (s: string) => s.replace(/--[^\n]*/g, "").replace(/\s+/g, " ").trim();

function statements(text: string, path: string): Statement[] {
  const out: Statement[] = [];
  for (const { re, kind } of [...VERBS, ...(MIGRATION.test(path) ? MOVES : [])]) {
    // SQL's own words are in capitals in code; a .sql file says them either way
    for (const m of text.matchAll(/\.sql$/i.test(path) ? new RegExp(re.source, "gi") : re)) {
      const start = text.lastIndexOf("\n", m.index) + 1;
      if (/^\s*(--|\/\/|\*|#)/.test(text.slice(start, m.index + 1))) continue; // talked about
      const table = m[2] ?? m[3] ?? m[4] ?? m[5];
      const rest = text.slice(m.index + m[0].length);
      const body = kind === "create" ? (/^\s*\(/.test(rest) ? bracketed(rest, rest.indexOf("(")) : null) : (/^[^;\x60]*/.exec(rest)?.[0] ?? "").replace(/["']\s*[,)].*$/s, "").replace(/["']$/, "");
      out.push({ kind, table, soft: kind === "create" && !!m[1], text: oneLine(body ?? ""), at: text.slice(0, m.index).split("\n").length });
    }
  }
  return out;
}

/** The columns a table is made with; null when they're put together somewhere else. */
function columns(body: string): Map<string, string> | null {
  if (!body || body.includes("${")) return null;
  const parts: string[] = [];
  let deep = 0;
  let part = "";
  for (const ch of body) {
    if (ch === "(") deep++;
    if (ch === ")") deep--;
    if (ch === "," && !deep) parts.push(part), (part = "");
    else part += ch;
  }
  parts.push(part);
  const out = new Map<string, string>();
  for (const p of parts.map((x) => x.trim()).filter(Boolean)) if (!/^(CONSTRAINT|PRIMARY\s+KEY|FOREIGN\s+KEY|UNIQUE|CHECK|EXCLUDE|INDEX|KEY)\b/i.test(p)) out.set(p.split(/\s/)[0].replace(/["\x60[\]]/g, ""), p);
  return out.size ? out : null;
}
const list = (xs: string[]) => (xs.length > 8 ? `${xs.slice(0, 8).join(", ")} and ${xs.length - 8} more` : xs.join(", "));

/** A statement put together in the code, with what isn't written there left open. */
function plain(t: string): string {
  const s = t.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, "(set elsewhere in the code)");
  return s.length > 140 ? `${s.slice(0, 139)}…` : s;
}

/** A Prisma schema's models, each with its fields. */
function models(text: string): Map<string, { fields: Map<string, string>; at: number }> {
  const out = new Map<string, { fields: Map<string, string>; at: number }>();
  for (const m of text.matchAll(/^model\s+(\w+)\s*\{([^}]*)\}/gm)) out.set(m[1], { at: text.slice(0, m.index).split("\n").length, fields: new Map(m[2].split("\n").map((l) => l.replace(/\/\/.*$/, "").trim()).filter((l) => /^\w/.test(l)).map((l) => [l.split(/\s/)[0], l.replace(/\s+/g, " ")])) });
  return out;
}

/** "was" to "now", by column or field. */
function fieldsDiffer(was: Map<string, string>, now: Map<string, string>): string[] {
  const gone = [...was.keys()].filter((k) => !now.has(k));
  const come = [...now.keys()].filter((k) => !was.has(k));
  const other = [...now.keys()].filter((k) => was.has(k) && was.get(k) !== now.get(k));
  return [...(come.length ? [`${list(come)} ${come.length === 1 ? "is" : "are"} new`] : []), ...(gone.length ? [`${list(gone)} ${gone.length === 1 ? "is" : "are"} gone`] : []), ...other.slice(0, 6).map((k) => `${k} is “${now.get(k)!.slice(k.length).trim()}”, was “${was.get(k)!.slice(k.length).trim()}”`)];
}

export function storedChanges(repo: string, base: string): StoredChange[] {
  const out: StoredChange[] = [];
  const all: { path: string; was: Statement[]; now: Statement[] }[] = [];
  for (const path of Object.keys(appFiles(repo, base))) {
    const prisma = path.endsWith(".prisma");
    if (!(prisma || /\.sql$/i.test(path) || isSourcePath(path)) || (ASIDE.test(path) && !MIGRATION.test(path))) continue;
    let now = "";
    try {
      now = readFileSync(join(repo, path), "utf8");
    } catch {} // gone
    const was = gitlog.showFile(repo, base, path) ?? "";
    if (now.length + was.length > 2_000_000) continue;
    if (prisma) {
      const [a, b] = [models(was), models(now)];
      for (const [name, m] of b) {
        if (!a.has(name)) out.push({ what: `A new table, ${name}: ${list([...m.fields.keys()])}`, existing: false, path, at: m.at });
        else for (const d of [fieldsDiffer(a.get(name)!.fields, m.fields)]) if (d.length) out.push({ what: `The table ${name}: ${d.join("; ")}`, existing: true, path, at: m.at });
      }
      for (const name of a.keys()) if (!b.has(name)) out.push({ what: `The table ${name} is gone`, existing: true, path, at: 1 });
      continue;
    }
    all.push({ path, was: statements(was, path), now: statements(now, path) });
  }
  const key = (s: Statement) => `${s.kind} ${s.table} ${s.text}`;
  const before = new Set(all.flatMap((f) => f.was.map(key)));
  const after = new Set(all.flatMap((f) => f.now.map(key)));
  const fresh = all.flatMap((f) => f.now.filter((s) => !before.has(key(s))).map((s) => ({ ...s, path: f.path })));
  const made = new Map(all.flatMap((f) => f.was.filter((s) => s.kind === "create").map((s) => [s.table, s] as const)));
  const put = (s: { path: string; at: number }, what: string, existing: boolean) => out.push({ what, existing, path: s.path, at: s.at });
  const isNew = (table: string) => !made.has(table) && fresh.some((s) => s.kind === "create" && s.table === table);
  const done = new Set<unknown>();
  // SQLite can't change most of a table: a new one is made, the rows are copied, and it takes the old one's name
  for (const r of fresh.filter((s) => s.kind === "alter")) {
    const to = /^RENAME TO ["\x60[]?(\w+)/i.exec(r.text)?.[1];
    const [copy, drop, make] = [fresh.find((s) => s.kind === "copy" && s.table === r.table), fresh.find((s) => s.kind === "drop" && s.table === to), fresh.find((s) => s.kind === "create" && s.table === r.table)];
    if (!to || !copy || !drop) continue;
    [r, copy, drop, make].forEach((x) => done.add(x));
    fresh.filter((s) => s.kind === "create" && s.table === to).forEach((x) => done.add(x));
    put(make ?? r, `The table ${to} is rebuilt: its rows are copied to a new one, and the old one is dropped`, true);
  }
  for (const s of fresh.filter((x) => !done.has(x))) {
    if (s.kind === "create") {
      const old = made.get(s.table);
      const cols = columns(s.text);
      if (!old) put(s, `A new table, ${s.table}${cols ? `: ${list([...cols.keys()])}` : ""}`, false);
      else {
        const was = columns(old.text);
        const d = cols && was ? fieldsDiffer(was, cols) : [];
        const altered = fresh.some((x) => x.kind === "alter" && x.table === s.table);
        put(s, `The table ${s.table} is made another way${d.length ? `: ${d.join("; ")}` : ""}${s.soft && !altered ? `. A database that already has it keeps the old one: nothing here alters it` : ""}`, true);
      }
    } else if (s.kind === "alter") put(s, `The table ${s.table} is altered: ${plain(s.text)}`, !isNew(s.table));
    else put(s, { drop: `The table ${s.table} is dropped, with what's in it`, copy: `Rows are copied into ${s.table}`, truncate: `The table ${s.table} is emptied`, delete: `Rows are deleted from ${s.table}`, update: `Rows already in ${s.table} are changed` }[s.kind], s.kind !== "copy" && !isNew(s.table));
  }
  // a table no longer made anywhere, and not dropped either
  for (const f of all) for (const s of f.was) if (s.kind === "create" && !after.has(key(s)) && !all.some((g) => g.now.some((n) => n.kind === "create" && n.table === s.table)) && !fresh.some((x) => x.kind === "drop" && x.table === s.table)) put({ path: f.path, at: 1 }, `The table ${s.table} isn't made any more. A database that has it keeps it`, false);
  return out.filter((x, i) => out.findIndex((y) => y.what === x.what) === i).sort((a, b) => Number(b.existing) - Number(a.existing));
}
