/**
 * Search the codebase by what code says and what it means (SQLite FTS5, porter stemming: "passwords" finds
 * "password").
 *
 * One row per function, with its words in columns ranked by how much they say about it:
 *   name      the function's name, split into words (getUserByEmail → get user by email)
 *   meaning   what a model wrote about it: its summary, step and branch labels, chart boxes citing its lines
 *   docs      its doc comment or docstring
 *   strings   its string literals: error messages, log lines, SQL, routes
 *   code      the identifiers in its body, split into words
 *   path      where it lives
 * plus a row per entry point (its label and what its chart says it does) and per chart box, so a hit can open
 * the exact box in the flowchart. Rebuilt by `cis index` and after model results are recorded.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chartKey, type ChartNode } from "./chart.ts";
import { PROMPTS } from "./infer.ts";
import type { DB } from "./store.ts";

const KEYWORDS = new Set("const let var function return if else for while do switch case break continue new this self async await import from export default class extends try catch finally throw typeof instanceof in of null undefined true false none def elif pass raise with as lambda yield not and or is void any string number boolean".split(" "));

/** getUserByEmail → "get user by email"; also keeps the identifier itself. */
export const words = (id: string) => id.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/[_\-.$]+/g, " ").toLowerCase().trim();

function codeWords(body: string): string {
  const seen = new Set<string>();
  for (const m of body.matchAll(/[A-Za-z_$][\w$]*/g)) {
    const id = m[0];
    if (id.length < 3 || KEYWORDS.has(id.toLowerCase())) continue;
    seen.add(id);
    if (seen.size > 400) break;
  }
  return [...seen].map((id) => (words(id) === id.toLowerCase() ? id : `${id} ${words(id)}`)).join(" ");
}

function stringsOf(body: string): string {
  const out = new Set<string>();
  for (const m of body.matchAll(/(["'`])((?:\\.|(?!\1)[^\\\n]){3,200})\1/g)) {
    const t = m[2].trim();
    if (/[a-z]{3}/i.test(t)) out.add(t);
    if (out.size > 60) break;
  }
  return [...out].join(" · ");
}

const AT = /^(.+):(\d+)(?:-(\d+))?$/;

/** Every box of a chart with its place in the tree ("0.detail.1.yes.0"), for search hits that open it. */
export function boxesOf(nodes: ChartNode[], prefix = ""): { path: string; node: ChartNode }[] {
  const out: { path: string; node: ChartNode }[] = [];
  nodes.forEach((n, i) => {
    const here = prefix ? `${prefix}.${i}` : String(i);
    out.push({ path: here, node: n });
    for (const k of ["yes", "no", "body", "detail"] as const) if (Array.isArray(n[k])) out.push(...boxesOf(n[k]!, `${here}.${k}`));
  });
  return out;
}

export function buildSearch(repo: string, db: DB): number {
  db.exec("DELETE FROM search");
  const ins = db.prepare("INSERT INTO search (kind, ref, path, line, name, meaning, docs, strings, code, place) VALUES (?,?,?,?,?,?,?,?,?,?)");
  // Small closures inside other functions (a sort comparator, `.map((r) => …)`) would outrank the function that
  // owns them on their own name: they're searched through their owner's code instead.
  const all = db.prepare("SELECT id, path, name, start, end, signature FROM functions").all() as { id: string; path: string; name: string; start: number; end: number; signature: string }[];
  const fns = all.filter((f) => f.end - f.start >= 4 || !all.some((o) => o !== f && o.path === f.path && o.start <= f.start && o.end >= f.end && o.end - o.start > f.end - f.start));
  const meaning = new Map<string, string[]>(); // function id → words a model wrote about it
  const add = (id: string, t: string) => meaning.set(id, [...(meaning.get(id) ?? []), t]);
  const byPath = new Map<string, typeof fns>();
  for (const f of fns) byPath.set(f.path, [...(byPath.get(f.path) ?? []), f]);
  const fnAt = (path: string, line: number) => (byPath.get(path) ?? []).filter((f) => line >= f.start && line <= f.end).sort((a, b) => a.end - a.start - (b.end - b.start))[0];

  // What models wrote: summaries, labels (target "<fid>@<line>"), and the latest chart of each entry point.
  for (const r of db.prepare("SELECT kind, target, text FROM inferences WHERE kind IN ('summary', 'branch', 'step') ORDER BY id").all() as { kind: string; target: string; text: string }[]) {
    add(r.target.replace(/@\d+$/, ""), r.text);
  }
  // Charts drawn under the current rules only (an older prompt's charts may hide branches the rules now require).
  const charts = db
    .prepare("SELECT target, text FROM inferences WHERE id IN (SELECT MAX(id) FROM inferences WHERE kind = 'chart' AND prompt_version = ? GROUP BY target)")
    .all(PROMPTS.chart.version) as { target: string; text: string }[];
  const chartOf = new Map(charts.map((c) => [c.target, c.text]));
  let rows = 0;
  db.exec("BEGIN");
  try {
    for (const c of charts) {
      let parsed: { summary?: string; steps: ChartNode[] } | null = null;
      try {
        parsed = JSON.parse(c.text);
      } catch {}
      if (!parsed?.steps) continue;
      for (const b of boxesOf(parsed.steps)) {
        const m = AT.exec(b.node.at ?? "");
        if (!m) continue;
        const fn = fnAt(m[1], Number(m[2]));
        if (fn) add(fn.id, b.node.text);
        ins.run("box", `${c.target}#${b.path}`, m[1], Number(m[2]), b.node.text, b.node.text, "", "", "", words(m[1]));
        rows++;
      }
    }
    for (const e of db.prepare("SELECT app, label, path, line FROM entries").all() as { app: string; label: string; path: string; line: number }[]) {
      const key = chartKey(db, e.app, e.label, e.path);
      let does = "";
      try {
        does = JSON.parse(chartOf.get(key) ?? "{}").summary ?? "";
      } catch {}
      ins.run("entry", key, e.path, e.line, e.label, does, "", "", "", words(e.path));
      rows++;
    }
    const facts = new Map<string, any>();
    for (const r of db.prepare("SELECT path, facts FROM file_cache").all() as { path: string; facts: string }[]) {
      try {
        facts.set(r.path, JSON.parse(r.facts));
      } catch {}
    }
    // files that drive the app from outside (a browser, a device, a simulator): end-to-end helpers, marked so a
    // question about how the app works doesn't land on them
    const DRIVER = /(^|[\/.])(@playwright\/test|playwright|playwright-core|puppeteer|puppeteer-core|uiautomator2?|appium|selenium|webdriverio|webdriver|detox|maestro)([\/.]|$)/i;
    const drives = (p: string) => (facts.get(p)?.imports ?? []).some((i: string) => DRIVER.test(i));
    for (const [path, list] of byPath) {
      let lines: string[];
      try {
        lines = readFileSync(join(repo, path), "utf8").split("\n");
      } catch {
        continue;
      }
      const ff = facts.get(path);
      for (const f of list) {
        const body = lines.slice(f.start - 1, f.end).join("\n");
        const fact = ff?.functions?.find((x: any) => x.start === f.start && x.name === f.name);
        // its doc comment; or for search, the plain comment lines right above it ("// Used for joining and for typed
        // answers"): they describe it as well, though they don't count as a doc for the gap
        let doc = fact?.docLines ? lines.slice(fact.docLines[0] - 1, fact.docLines[1]).join(" ").replace(/\/\*\*?|\*\/|^\s*\*|"""|'''|#/gm, " ") : "";
        if (!doc) {
          const above: string[] = [];
          for (let i = f.start - 2; i >= 0 && i >= f.start - 8 && /^\s*(\/\/|#(?!!))/.test(lines[i]); i--) above.unshift(lines[i].replace(/^\s*(\/\/+|#)\s?/, ""));
          doc = above.join(" ");
        }
        const short = f.name.split(".").at(-1)!;
        ins.run("fn", f.id, f.path, f.start, `${f.name} ${words(short)} ${words(f.name)}`, (meaning.get(f.id) ?? []).join(" · "), doc, stringsOf(body), codeWords(body), `${words(f.path)}${drives(f.path) ? " drivesui" : ""}`);
        rows++;
        // the branches it takes on a value (kind === "join", case .join:, ROOM ->): steps a question can land on,
        // in a big render() or reducer with no function named for each case
        for (const b of branchesOf(lines, f.start, f.end, f.path)) {
          // name: the words to match; meaning: the step as people read it ("kind is join")
          // (its function's name counts a little, with the path: "the timer's countdown" is the countdown in TimerCard)
          ins.run("branch", `${f.id}@${b.line}`, f.path, b.line, `${words(b.value)} ${b.subject ? words(b.subject) : ""}`.trim(), b.label, "", "", "", `${words(f.path)} ${words(short)} ${words(f.name)}${drives(f.path) ? " drivesui" : ""}`);
          rows++;
        }
        // the controls a view shows, by their words: Toggle("Sync") is where sync is turned on or off
        for (const c of controlsOf(lines, f.start, f.end)) {
          ins.run("branch", `${f.id}@${c.line}`, f.path, c.line, `${words(c.label)} ${c.does}`, `user ${c.verb} “${c.label}”`, "", "", "", `${words(f.path)} ${words(short)} ${words(f.name)}`);
          rows++;
        }
      }
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return rows;
}

// A line that branches: if / else if / switch case / when entry / ternary / match
const BRANCHY = /\b(if|case|when|elif|switch|guard)\b|->|\?\s*[^?]|=>/;
const VALUE_PATTERNS: RegExp[] = [
  /([\w.$]+)\s*(?:===?)\s*(['"`])([\w][\w -]{1,38})\2/g, // s.kind === "join" (not !==: that's every other case)
  /(['"`])([\w][\w -]{1,38})\1\s*(?:===?)\s*([\w.$]+)/g, // "join" === s.kind
  /\bcase\s+(['"`])([\w][\w -]{1,38})\1/g, // case "join":
  /\bcase\s+(?:let\s+)?\.(\w+)/g, // Swift: case .join
  /([\w.]+)\s*==\s*\.(\w+)\b/g, // Swift: step == .join
  /^\s*((?:[\w]+\.)*[A-Z][A-Z0-9_]{1,40})(?:\s*,\s*(?:[\w]+\.)*[A-Z][A-Z0-9_]+)*\s*->/g, // Kotlin: ROOM -> / Step.ROOM ->
  /([\w.]+)\s*==\s*((?:[\w]+\.)*[A-Z][A-Z0-9_]{1,40})\b/g, // Kotlin: step == Step.ROOM
];

const CONTROLS: [RegExp, string, string][] = [
  [/\b(Toggle|Switch)\s*\(\s*"([^"]{2,40})"/g, "toggles", "toggle switch turn on off enable disable"],
  [/\bPicker\s*\(\s*"([^"]{2,40})"/g, "picks", "pick choose select"],
  [/\b(?:Slider|Stepper)\s*\(\s*"([^"]{2,40})"/g, "adjusts", "adjust change set"],
  [/\b(?:TextField|SecureField|OutlinedTextField)\s*\(\s*"([^"]{2,40})"/g, "types into", "type enter write input"],
];

/** Controls with a label in a view's lines (a toggle, a picker, a slider, a text field): steps a question can land on. */
export function controlsOf(lines: string[], start: number, end: number): { line: number; label: string; verb: string; does: string }[] {
  const out: { line: number; label: string; verb: string; does: string }[] = [];
  for (let i = start - 1; i < Math.min(end, lines.length); i++) {
    for (const [re, verb, does] of CONTROLS) for (const m of lines[i].matchAll(re)) out.push({ line: i + 1, label: m[m.length - 1], verb, does });
  }
  return out.slice(0, 20);
}

/** The branches in a function's lines that compare a value to a literal or an enum case, once per value. */
export function branchesOf(lines: string[], start: number, end: number, path: string): { line: number; value: string; subject: string | null; label: string }[] {
  const out: { line: number; value: string; subject: string | null; label: string }[] = [];
  const seen = new Set<string>();
  for (let i = start - 1; i < Math.min(end, lines.length); i++) {
    const l = lines[i];
    if (!BRANCHY.test(l)) continue;
    for (const [k, re] of VALUE_PATTERNS.entries()) {
      for (const m of l.matchAll(re)) {
        let subject: string | null = null;
        let value: string;
        if (k === 0) [subject, value] = [m[1], m[3]];
        else if (k === 1) [value, subject] = [m[2], m[3]];
        else if (k === 2) value = m[2];
        else if (k === 3) value = m[1];
        else if (k === 5) value = m[1].split(".").pop()!;
        else [subject, value] = [m[1], m[2].split(".").pop()!];
        if (/^(true|false|null|nil|none|undefined|object|string|number|function|boolean|GET|POST|OK)$/i.test(value)) continue;
        const v = value.toLowerCase();
        if (seen.has(v)) continue;
        seen.add(v);
        const subj = subject?.split(".").pop() ?? null;
        out.push({ line: i + 1, value, subject: subj, label: `${subj ? `${subj} is ` : "when "}${/^[A-Z0-9_]+$/.test(value) ? value.toLowerCase() : value}` });
      }
    }
  }
  return out.slice(0, 40);
}

export interface Hit {
  kind: "fn" | "entry" | "box" | "branch";
  ref: string;
  path: string;
  line: number;
  name: string;
  why: string; // the matching words, [marked]
}

/** Ranked hits: every word must match (as a prefix), name and meaning count most. */
export function search(db: DB, query: string, limit = 20): Hit[] {
  const terms = (query.match(/[\p{L}\p{N}_]+/gu) ?? []).map((t) => t.toLowerCase()).filter((t) => t.length > 1);
  if (!terms.length) return [];
  const run = (q: string) =>
    db
      .prepare(
        `SELECT kind, ref, path, line, name, snippet(search, -1, '[', ']', '…', 10) AS why
         FROM search WHERE search MATCH ? ORDER BY bm25(search, 0, 0, 0, 0, 10, 6, 4, 3, 1.5, 1) LIMIT ?`,
      )
      .all(q, limit) as unknown as Hit[];
  const quoted = terms.map((t) => `"${t.replace(/"/g, "")}"*`);
  let hits = run(quoted.join(" "));
  if (!hits.length && terms.length > 1) hits = run(quoted.join(" OR "));
  return hits.map((h) => ({ ...h, line: Number(h.line), name: h.kind === "fn" ? h.name.split(" ")[0] : h.name }));
}

/** Search, rebuilding the index first if model results were recorded since it was built. */
export function searchFresh(repo: string, db: DB, query: string, limit = 20): Hit[] {
  const stale = (db.prepare("SELECT value FROM meta WHERE key = 'search_stale'").get() as { value: string } | undefined)?.value;
  const empty = !(db.prepare("SELECT 1 FROM search LIMIT 1").get());
  if (stale === "1" || empty) {
    buildSearch(repo, db);
    db.prepare("INSERT OR REPLACE INTO meta VALUES ('search_stale', '0')").run();
  }
  return search(db, query, limit).map((h) => (h.kind === "fn" ? { ...h, why: lineWhy(repo, db, h, query) ?? h.why } : h));
}

/** The line of a function that matched (its doc, a string, the code), with the words marked: not a token soup. */
function lineWhy(repo: string, db: DB, h: Hit, query: string): string | null {
  const f = db.prepare("SELECT start, end FROM functions WHERE id = ?").get(h.ref) as { start: number; end: number } | undefined;
  if (!f) return null;
  let lines: string[];
  try {
    lines = readFileSync(join(repo, h.path), "utf8").split("\n");
  } catch {
    return null;
  }
  const terms = (query.match(/[\p{L}\p{N}_]+/gu) ?? []).map((t) => t.toLowerCase()).filter((t) => t.length > 1);
  const from = Math.max(0, f.start - 4); // a doc comment just above counts
  let best: { i: number; n: number } | null = null;
  for (let i = from; i < Math.min(lines.length, f.end); i++) {
    const l = lines[i].toLowerCase();
    const n = terms.filter((t) => l.includes(t)).length;
    if (n && (!best || n > best.n)) best = { i, n };
  }
  if (!best) return null;
  const text = lines[best.i].trim().slice(0, 140);
  const marked = terms.reduce((acc, t) => acc.replace(new RegExp(`(${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi"), "[$1]"), text);
  return `${best.i + 1}: ${marked}`;
}

export function renderHits(hits: Hit[], query: string): string {
  if (!hits.length) return `Nothing matches "${query}".`;
  const out = [`${hits.length} match${hits.length === 1 ? "" : "es"} for "${query}":`, ""];
  for (const h of hits) {
    const what = h.kind === "fn" ? `${h.name}()` : h.kind === "entry" ? `entry ${h.ref.replace(/^entry:[^:]*:/, "")}` : `chart box "${h.name}" in ${h.ref.split("#")[0].replace(/^entry:[^:]*:/, "")}`;
    out.push(`  ${what}  ${h.path}:${h.line}`);
    if (h.why && h.kind === "fn") out.push(`    ${h.why.replace(/\s+/g, " ").slice(0, 120)}`);
  }
  return out.join("\n");
}
