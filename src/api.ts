/**
 * What a change does to the API: endpoints added and removed, and for the rest what they answer and take, compared
 * with the main branch's version. Read from the code (contract.ts) or from an OpenAPI file (openapi.ts); each
 * difference comes with where the repo uses it. An endpoint that isn't read is listed as that, never as the same.
 *
 * Whether a difference breaks someone isn't decided here: callers outside the repo can't be seen.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadApiAnswers, recordApi, type Answered, type ApiAnswer } from "./agreed.ts";
import { appOf, loadWorkspace } from "./apps.ts";
import { appFiles } from "./beforeafter.ts";
import { changeRange } from "./card.ts";
import { Reader, type Answer, type Contract, type Fields, type Taken } from "./contract.ts";
import { collectEntries, type Entry } from "./entries.ts";
import * as gitlog from "./gitlog.ts";
import { matchScore } from "./httptests.ts";
import { LinkIndex } from "./links.ts";
import { entryUrls } from "./mounts.ts";
import { oneOf, partsOf, readSpec, SPEC_FILE } from "./openapi.ts";
import { initParsers, isSourcePath, isTestPath, parseFile, type FileFacts } from "./parse.ts";
import { coverage } from "./reqs.ts";
import { askers, partOf, coversOf, type Covers } from "./screens.ts";
import { UserError, type DB } from "./store.ts";

export interface Use {
  path: string;
  line: number;
  screen: string | null; // when the file is a screen's
  still?: number | null; // for a field that's gone: a line that names it now; null when none does
}
export interface ApiChange {
  op: "gone" | "new" | "changed";
  part: "endpoint" | "field" | "status" | "words" | "input";
  text: string; // "capacity is gone (number)"
  users: Use[]; // where the repo read it, on the main branch
}
export interface ApiDiff {
  endpoint: string; // "GET /api/rooms", as it's called
  names: string[]; // what requirements call it
  app: string;
  verdict: "changed" | "new" | "removed";
  changes: ApiChange[];
  shape?: string[]; // of a new endpoint: what it takes and answers, in words
  made?: string; // all of that, as a fingerprint
  callers: Use[]; // calls to it in the repo as it is
  at: string; // path:line
  source: string; // "code", or the OpenAPI file
}
export interface ApiReading {
  items: ApiDiff[];
  same: string[]; // no difference in what's read
  unread: { endpoint: string; why: string; touched: boolean }[]; // touched: code it's known to use changed here
  partly: string[]; // of `same`, those with something that isn't read
  specs: string[]; // OpenAPI files that couldn't be read, and why
  seconds: number;
}

// ---------------------------------------------------------------- one side

interface Ep {
  key: string;
  endpoint: string;
  names: string[];
  app: string;
  at: string;
  path: string;
  contract: Contract | null;
  why: string; // why there's no contract
  source: string;
}
interface Seen {
  eps: Map<string, Ep>;
  spec: Map<string, Ep>;
  screens: Map<string, string>; // file → screen
  files: string[];
  reader: Reader;
  text: (p: string) => string;
  badSpecs: string[];
  others: { endpoint: string; path: string; why: string }[]; // what answers requests and isn't read
}

const plainPath = (p: string) => p.replace(/\/(?:[:$*][^/]*|\{[^/]*\}|\[[^/]*\])/g, "/{}").replace(/(.)\/$/, "$1");
const VERBS = /^(GET|POST|PUT|PATCH|DELETE|HEAD|ANY|ALL) \//;
const JS = /\.[cm]?[jt]sx?$/;
const LANG: [RegExp, string][] = [[/\.py$/, "Python"], [/\.swift$/, "Swift"], [/\.kts?$/, "Kotlin"]];

async function look(repo: string, dir: string, old: boolean, now: Set<string>, cache: Map<string, string>): Promise<Seen> {
  const all = gitlog.listFiles(dir).filter((p) => existsSync(join(dir, p)));
  const text = (p: string) => {
    try {
      return readFileSync(join(dir, p), "utf8");
    } catch {
      return "";
    }
  };
  const facts = new Map<string, FileFacts>();
  for (const p of all.filter(isSourcePath)) {
    if (statSync(join(dir, p)).size > 1_000_000) continue;
    const data = readFileSync(join(dir, p));
    const known = cache.get(createHash("sha1").update(`blob ${data.length}\0`).update(data).digest("hex"));
    const ff = known ? (JSON.parse(known) as FileFacts) : parseFile(p, data.toString("utf8"));
    if (ff) facts.set(p, ff);
  }
  const ws = loadWorkspace(dir, all, isSourcePath);
  const links = new LinkIndex(ws.aliases);
  for (const [p, ff] of facts) links.set(p, ff);
  links.flush();
  const entries = collectEntries(ws.apps, facts, links);
  const urls = entryUrls(dir, facts, links, entries);
  const files = [...facts].filter(([, ff]) => !ff.isTest).map(([p]) => p);
  const reader = new Reader({ repo, old: old ? dir : null, gone: old ? new Set([...now].filter((p) => !all.includes(p))) : new Set(), sources: files.filter((p) => JS.test(p)) });

  const eps = new Map<string, Ep>();
  const keyOf = (endpoint: string) => {
    const [verb, path] = endpoint.split(" ");
    return `${verb} ${plainPath(path)}`;
  };
  for (const e of entries.filter((x) => x.kind === "route" && VERBS.test(x.label))) {
    const endpoint = urls.get(e) ?? e.label;
    // two apps can both have a GET /health
    const key = [keyOf(endpoint), `${e.app} ${keyOf(endpoint)}`].find((k) => !eps.has(k));
    if (!key) continue;
    const { contract, why } = contractOf(reader, e);
    eps.set(key, { key, endpoint, names: [...new Set([e.label, endpoint])], app: e.app, at: `${e.path}:${e.line}`, path: e.path, contract, why, source: "code" });
  }
  const spec = new Map<string, Ep>();
  const badSpecs: string[] = [];
  for (const p of all.filter((x) => SPEC_FILE.test(x) && !isTestPath(x))) {
    try {
      for (const d of readSpec(text(p), p)) {
        const endpoint = `${d.verb} ${d.path}`;
        if (!spec.has(keyOf(endpoint))) spec.set(keyOf(endpoint), { key: keyOf(endpoint), endpoint, names: [endpoint], app: appOf(ws.apps, p)?.name ?? "", at: p, path: p, contract: { answers: d.answers, takes: d.takes, files: [p] }, why: "", source: p });
      }
    } catch (e) {
      badSpecs.push(`${p}: ${(e as Error).message}`);
    }
  }
  const screens = new Map(entries.filter((e) => e.kind === "screen").map((e) => [e.path, e.label.replace(/^screen /, "")]));
  const others = entries
    .filter((e) => e.kind === "procedure" || e.kind === "handler")
    .map((e) => ({ endpoint: e.kind === "procedure" ? e.label : (/supabase\/functions\/([^/]+)\//.exec(e.path)?.[1] ?? `${e.label} (${e.path})`), path: e.path, why: e.kind === "procedure" ? "Procedures aren't read yet." : "Serverless functions aren't read yet." }));
  return { eps, spec, screens, files, reader, text, badSpecs, others };
}

function contractOf(reader: Reader, e: Entry): { contract: Contract | null; why: string } {
  const other = LANG.find(([rx]) => rx.test(e.path));
  if (other) return { contract: null, why: `Its code is ${other[1]}. An OpenAPI file would say what it answers.` };
  if (!JS.test(e.path)) return { contract: null, why: "Its code isn't JavaScript or TypeScript." };
  const [verb, route] = e.label.split(" ");
  const remix = /(^|\/)app\/routes\//.test(e.path);
  const byFile = remix || /(^|\/)route\.[jt]s$/.test(e.path) || /(^|\/)pages\/api\//.test(e.path);
  let c: Contract | null = null;
  try {
    c = reader.read({ path: e.path, line: e.line, verb: remix ? (verb === "GET" ? "loader" : "action") : verb, route, byFile });
  } catch (err) {
    return { contract: null, why: `Reading it failed: ${(err as Error).message.split("\n")[0]}` };
  }
  if (!c) return { contract: null, why: "The function that answers wasn't found." };
  if (!c.answers.length) return { contract: null, why: "How it answers can't be followed from its code." };
  return { contract: c, why: "" };
}

// ---------------------------------------------------------------- the difference

const nameOf = (k: string) => (k.startsWith("[].") ? k.slice(3) : k) || "the whole answer";
const kindOf = (t: string) => (t === "?" ? "type not read" : t);
const quoted = (s: string) => `"${s.length > 80 ? `${s.slice(0, 79)}…` : s}"`;
const parentOf = (k: string) => (/^(.*?)(\[\])?\.[^.]*$/.exec(k) ? k.replace(/(\[\])?\.[^.]*$/, "") : k.startsWith("[]") ? "" : k ? "" : null);
/** What an object or list has in it, by name: "client is new (object)" could be anything. */
function inside(k: string, all: Fields): string {
  const own = Object.keys(all).filter((x) => x !== k && parentOf(x) === k).map((x) => x.split(".").at(-1)!);
  return own.length ? ` with ${own.slice(0, 10).join(", ")}${own.length > 10 ? ` and ${own.length - 10} more` : ""}` : "";
}
type Draft = Omit<ApiChange, "users"> & { field?: { name: string; decl: string | undefined } };

function fieldsDiff(a: Fields, b: Fields, on: string): Draft[] {
  const say = (s: string) => (on ? `${on}: ${s}` : s);
  const field = (k: string, f: Fields[string]) => ({ name: k.split(".").at(-1)!.replace(/\[\]/g, ""), decl: f.decl });
  // when something with fields of its own comes or goes, it's named once
  const top = (from: Fields, other: Fields) => Object.keys(from).filter((k) => k && !(k in other) && !hidden(k, from, other));
  const hidden = (k: string, from: Fields, other: Fields) => {
    for (let p = parentOf(k); p !== null; p = parentOf(p)) {
      if (p && p in from && !(p in other)) return true;
      if ((other[p]?.type ?? "?") === "?" || !/^(object|list)( or null)?$/.test(other[p]?.type)) return true; // it's another kind of thing now, or isn't read
      if (!p) break;
    }
    return false;
  };
  const out: Draft[] = [];
  for (const k of top(a, b)) out.push({ op: "gone", part: "field", text: say(`${nameOf(k)} is gone (${kindOf(a[k].type)})`), field: field(k, a[k]) });
  for (const k of Object.keys(a)) {
    if (!(k in b)) continue;
    const [x, y] = [a[k], b[k]];
    if (x.type !== y.type && x.type !== "?" && y.type !== "?") for (const t of retyped(nameOf(k), x.type, y.type)) out.push({ op: "changed", part: "field", text: say(t), field: field(k, x) });
    if (x.optional !== y.optional) out.push({ op: "changed", part: "field", text: say(y.optional ? `${nameOf(k)} may be missing now` : `${nameOf(k)} is always there now`), field: field(k, x) });
  }
  for (const k of top(b, a)) out.push({ op: "new", part: "field", text: say(`${nameOf(k)} is new (${kindOf(b[k].type)}${inside(k, b)})`) });
  return out;
}

/** "state's type now allows "late"" for a list of values that grew; otherwise what it is and was. */
function retyped(name: string, was: string, now: string): string[] {
  const [a, b] = [partsOf(was), partsOf(now)];
  const values = (xs: string[] | null) => !!xs && xs.some((x) => x[0] === '"') && xs.every((x) => x[0] === '"' || x === "null");
  if (!a || !b || !values(a) || !values(b)) return [`${name} is now ${now}, was ${was}`];
  const [more, less] = [b.filter((x) => !a.includes(x)), a.filter((x) => !b.includes(x))];
  return [...(more.length ? [`${name}'s type now allows ${oneOf(more)}`] : []), ...(less.length ? [`${name}'s type no longer allows ${oneOf(less)}`] : [])];
}

const says = (a: Answer) => (a.says.length ? ` ${a.says.map(quoted).join(" or ")}` : "");
function contractDiff(a: Contract, b: Contract): Draft[] {
  const ok = (c: Contract) => c.answers.filter((x) => /^2|^\?$|^default$/.test(x.status));
  const out: Draft[] = [];
  const before = new Map(a.answers.map((x) => [x.status, x]));
  const after = new Map(b.answers.map((x) => [x.status, x]));
  const [x, y] = [ok(a), ok(b)];
  const statuses: Draft[] = [];
  // the one good answer, with another status
  const moved = x.length === 1 && y.length === 1 && x[0].status !== y[0].status ? [x[0], y[0]] : null;
  if (moved) {
    if (moved.every((m) => m.status !== "?")) out.push({ op: "changed", part: "status", text: `answers ${y[0].status}, was ${x[0].status}` });
    before.delete(x[0].status);
    after.delete(y[0].status);
    out.push(...fieldsDiff(x[0].fields, y[0].fields, ""));
  }
  const named = (s: string) => (s === "?" ? "another answer" : s === "redirect" ? "a redirect" : s === "default" ? "any other answer" : s);
  for (const [s, was] of before) {
    const now = after.get(s);
    if (!now) continue;
    const good = /^2|^\?$|^default$/.test(s);
    out.push(...fieldsDiff(was.fields, now.fields, good && x.length + (moved ? 0 : 0) <= 1 ? "" : named(s)));
    const [less, more] = [was.says.filter((w) => !now.says.includes(w)), now.says.filter((w) => !was.says.includes(w))];
    if ((now.unread ?? 0) > (was.unread ?? 0)) statuses.push({ op: "new", part: "words", text: `${named(s)} can now be answered for another reason, whose words couldn't be read` });
    if (less.length === 1 && more.length === 1) statuses.push({ op: "changed", part: "words", text: `${named(s)} now says ${quoted(more[0])}, was ${quoted(less[0])}` });
    else {
      for (const w of more) statuses.push({ op: "new", part: "words", text: `${named(s)} can now say ${quoted(w)}` });
      for (const w of less) statuses.push({ op: "gone", part: "words", text: `${named(s)} no longer says ${quoted(w)}` });
    }
  }
  for (const [s, now] of after) if (!before.has(s)) out.push({ op: "new", part: "status", text: `can now answer ${named(s)}${says(now)}` });
  for (const [s, was] of before) if (!after.has(s)) out.push({ op: "gone", part: "status", text: `no longer answers ${named(s)}${says(was)}` });
  out.push(...statuses);
  const where = (t: Taken) => (t.from === "header" ? `the ${t.name} header` : `${t.name} from the ${t.from}`);
  const comma = (t: Taken) => (t.from === "header" ? `the ${t.name} header` : `${t.name}, from the ${t.from},`);
  for (const [k, t] of Object.entries(b.takes)) {
    const was = a.takes[k];
    if (!was) out.push({ op: "new", part: "input", text: `now ${t.needed ? "needs" : "reads"} ${where(t)}` });
    else {
      if (t.needed !== null && was.needed !== null && t.needed !== was.needed) out.push({ op: "changed", part: "input", text: `${comma(t)} is ${t.needed ? "required" : "optional"} now` });
      if (t.type !== was.type && t.type !== "?" && was.type !== "?") out.push({ op: "changed", part: "input", text: `${comma(t)} is now ${t.type}, was ${was.type}` });
    }
  }
  for (const [k, t] of Object.entries(a.takes)) if (!b.takes[k]) out.push({ op: "gone", part: "input", text: `no longer reads ${where(t)}` });
  return out;
}
/** What the numbers an endpoint answers with mean, as HTTP defines them. */
const MEANS: Record<string, string> = { "200": "it worked", "201": "it worked, something was made", "202": "taken, to be done later", "204": "it worked, nothing to show", "400": "what was sent isn't right", "401": "not signed in", "402": "payment needed", "403": "not allowed", "404": "no such thing", "409": "not possible as things are now", "410": "no longer there", "413": "too big", "415": "not a kind it takes", "422": "what was sent isn't right", "429": "too many requests", "500": "something broke on the server", "502": "something it relies on failed", "503": "not available now" };
/** For people: each number explained the first time an endpoint's lines name it, and screens by the names they've been given. */
export function inWords(items: ApiItem[], called: (screen: string) => string | null): ApiItem[] {
  return items.map((i) => {
    const seen = new Set<string>();
    const plain = (t: string) =>
      t.replace(/^((?:can now answer |no longer answers |answers )?)(\d{3})(, was (\d{3})|(?= |$))/, (all, verb, s, rest, was) => {
        if (was) return `${verb}${s}${MEANS[s] ? ` (${MEANS[s]})` : ""}, was ${was}${MEANS[was] ? ` (${MEANS[was]})` : ""}`;
        if (!MEANS[s] || seen.has(s)) return all;
        seen.add(s);
        return `${verb}${s} (${MEANS[s]})${rest}`;
      });
    const names = (us: Use[]) => us.map((u) => ({ ...u, screen: u.screen && (called(u.screen) ? `“${called(u.screen)}”` : u.screen) }));
    return { ...i, changes: i.changes.map((c) => ({ ...c, text: plain(c.text), users: names(c.users) })), callers: names(i.callers), ...(i.shape ? { shape: i.shape.map(plain) } : {}) };
  });
}
/** What an endpoint takes and answers, in words: for a new one there's nothing to compare it with. */
export function shapeOf(c: Contract): string[] {
  const out: string[] = [];
  const need = (t: Taken) => `${t.from === "header" ? `the ${t.name} header` : t.name}${t.type !== "?" ? ` (${t.type}${t.needed === false ? ", optional" : ""})` : t.needed === false ? " (optional)" : ""}`;
  for (const from of ["address", "body", "header"] as const) {
    const ts = Object.values(c.takes).filter((t) => t.from === from);
    if (ts.length) out.push(`takes ${ts.map(need).join(", ")}${from === "body" ? " in the body" : from === "address" ? " in the address" : ""}`);
  }
  for (const a of [...c.answers].sort((x, y) => x.status.localeCompare(y.status, undefined, { numeric: true }))) {
    const keys = Object.keys(a.fields).filter((k) => k && !parentOf(k));
    const some = keys.slice(0, 12).map((k) => `${nameOf(k)} (${kindOf(a.fields[k].type)}${a.fields[k].optional ? ", may be missing" : ""})`);
    const list = a.fields[""]?.type.startsWith("list");
    const status = a.status === "?" ? "another status" : a.status === "default" ? "anything else" : a.status === "redirect" ? "a redirect" : a.status;
    out.push(`answers ${status}${a.says.length ? says(a) : some.length ? ` with ${list ? "a list of " : ""}${some.join(", ")}${keys.length > 12 ? ` and ${keys.length - 12} more` : ""}` : ""}`);
  }
  return out;
}
const madeOf = (c: Contract) => createHash("sha256").update(JSON.stringify([c.answers.map((a) => [a.status, [...a.says].sort(), Object.entries(a.fields).map(([k, f]) => [k, f.type, f.optional]).sort()]).sort(), Object.entries(c.takes).sort()])).digest("hex").slice(0, 16);

const wholeUnread = (c: Contract) => c.answers.filter((a) => /^2|^\?$/.test(a.status)).some((a) => (a.fields[""]?.type ?? "?") === "?" && a.status !== "204") && c.answers.length > 0;
const someUnread = (c: Contract) => c.answers.some((a) => a.status === "?" || Object.values(a.fields).some((f) => f.type === "?"));

// ---------------------------------------------------------------- who uses it

/** Calls written with the endpoint's path, in any language: fetch("/api/rooms"), axios.post(`${API}/rooms/${id}`). */
function callersIn(s: Seen, eps: Ep[]): Map<string, Use[]> {
  const out = new Map<string, Use[]>();
  if (!eps.length) return out;
  const files = new Map<string, Set<string>>(); // the file an endpoint is registered in names its path too
  for (const e of eps) files.set(e.key, new Set([e.path]));
  for (const p of s.files) {
    if (/(^|\/)(middleware|proxy)\.[cm]?[jt]s$/.test(p)) continue; // lists paths to guard; calls none
    const t = s.text(p);
    for (const m of t.matchAll(/[`'"]((?:https?:\/\/[^/`'"\s]+|(?:\$?\{[^}]*\}|\\\([^)]*\)))?\/[^`'"\s]{1,160})[`'"]/g)) {
      const head = t.slice(Math.max(0, m.index - 40), m.index);
      if (/(\bfrom|\bimport|\brequire\(|\bimport\()\s*$/.test(head)) continue;
      const path = m[1].replace(/^https?:\/\/[^/]+/, "").replace(/\$?\{[^}]*\}|\\\([^)]*\)/g, "X").replace(/[?#].*$/, "");
      const scored = eps.map((e) => ({ e, n: matchScore(e.endpoint.split(" ")[1], path) })).filter((x) => x.n > 0);
      const top = Math.max(0, ...scored.map((x) => x.n));
      const hits = scored.filter((x) => x.n === top).map((x) => x.e);
      if (!hits.length || new Set(hits.map((e) => plainPath(e.endpoint.split(" ")[1]))).size > 1) continue;
      // the method, when the call says it
      const call = t.slice(m.index, m.index + 300).split(/\n\s*\n|;\n/)[0];
      const verb = (/\bmethod["']?\s*[:=]\s*["'.]?(\w+)/.exec(call)?.[1] ?? /\.(get|post|put|patch|delete)\s*(?:<[^>]*>)?\(\s*$/i.exec(head)?.[1] ?? (/\bfetch\(\s*$/.test(head) ? "GET" : null))?.toUpperCase();
      const line = t.slice(0, m.index).split("\n").length;
      for (const e of hits) {
        const v = e.endpoint.split(" ")[0];
        if (files.get(e.key)!.has(p) || (verb && v !== "ANY" && v !== "ALL" && v !== verb && /^(GET|POST|PUT|PATCH|DELETE|HEAD)$/.test(verb))) continue;
        const got = out.get(e.key) ?? [];
        if (!got.some((g) => g.path === p && g.line === line)) got.push({ path: p, line, screen: s.screens.get(p) ?? null });
        out.set(e.key, got);
      }
    }
  }
  return out;
}
const lineNaming = (text: string, name: string): number | null => {
  const n = name.replace(/[^\w$]/g, "\\$&");
  const rx = new RegExp(`\\.${n}\\b|\\[["']${n}["']\\]|\\{[^}\\n]*\\b${n}\\b[^}\\n]*\\}\\s*=`); // x.name, x["name"], const { name } = x
  const i = text.split("\n").findIndex((l) => rx.test(l));
  return i < 0 ? null : i + 1;
};

// ---------------------------------------------------------------- both sides

/** Compare the API as it was at a commit with the working tree's. */
export async function compareApi(repoArg: string, base: string, db?: DB): Promise<ApiReading> {
  const t0 = Date.now();
  await initParsers();
  const repo = realpathSync(repoArg);
  const cache = new Map<string, string>();
  try {
    for (const r of (db?.prepare("SELECT blob, facts FROM file_cache").all() ?? []) as { blob: string; facts: string }[]) cache.set(r.blob, r.facts);
  } catch {}
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "cis-api-")));
  const sides: Seen[] = [];
  try {
    const old = join(tmp, "old");
    gitlog.git(repo, ["clone", "--quiet", "--shared", "--no-checkout", repo, old]);
    gitlog.git(old, ["checkout", "--quiet", "--detach", base]);
    const here = new Set(gitlog.listFiles(repo).filter((p) => existsSync(join(repo, p))));
    const a = await look(repo, old, true, here, cache);
    sides.push(a);
    const b = await look(repo, repo, false, here, cache);
    sides.push(b);
    const changed = new Set([...new Set([...here, ...a.files, ...b.files])].filter((p) => a.text(p) !== b.text(p)));
    return { ...diff(a, b, changed), seconds: (Date.now() - t0) / 1000 };
  } finally {
    for (const s of sides) s.reader.close();
    rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function diff(a: Seen, b: Seen, changed: Set<string>): Omit<ApiReading, "seconds"> {
  const found: { old: Ep | null; now: Ep | null; drafts: Draft[] }[] = [];
  const out: Omit<ApiReading, "seconds"> = { items: [], same: [], unread: [], partly: [], specs: [...new Set([...a.badSpecs, ...b.badSpecs])] };
  for (const key of new Set([...a.eps.keys(), ...b.eps.keys(), ...a.spec.keys(), ...b.spec.keys()])) {
    const inCode = a.eps.has(key) || b.eps.has(key);
    const [x, y] = inCode ? [a.eps.get(key) ?? null, b.eps.get(key) ?? null] : [a.spec.get(key) ?? null, b.spec.get(key) ?? null];
    const [sx, sy] = [a.spec.get(key) ?? null, b.spec.get(key) ?? null];
    if (!x || !y) {
      found.push({ old: x, now: y, drafts: [{ op: x ? "gone" : "new", part: "endpoint", text: x ? "the endpoint is gone" : "a new endpoint" }] });
      continue;
    }
    let [from, to] = [x, y];
    let drafts = x.contract && y.contract ? contractDiff(x.contract, y.contract) : [];
    if (!drafts.length && inCode && sx && sy) {
      // the file says more than the code, or speaks for code that isn't read
      const d = contractDiff(sx.contract!, sy.contract!);
      if (d.length || !x.contract || !y.contract) [from, to, drafts] = [{ ...sx, names: x.names }, { ...sy, names: y.names }, d];
    }
    if (drafts.length) {
      found.push({ old: from, now: to, drafts });
      continue;
    }
    const files = [y.path, ...(from.contract?.files ?? []), ...(to.contract?.files ?? [])];
    const touched = files.some((f) => changed.has(f));
    if (!from.contract || !to.contract) out.unread.push({ endpoint: y.endpoint, why: y.why || x.why, touched });
    else if (wholeUnread(from.contract) || wholeUnread(to.contract)) out.unread.push({ endpoint: y.endpoint, why: "What it answers has no type that can be read.", touched });
    else {
      out.same.push(y.endpoint);
      if (someUnread(to.contract)) out.partly.push(y.endpoint);
    }
  }
  out.unread.push(...b.others.map((o) => ({ endpoint: o.endpoint, why: o.why, touched: changed.has(o.path) })));
  out.unread.sort((p, q) => Number(q.touched) - Number(p.touched));
  if (!found.length) return out;

  const wants = found.flatMap((f) => f.drafts.map((d) => d.field)).filter((f): f is { name: string; decl: string } => !!f?.decl);
  // a handler and what it's made of don't count as using their own answer
  const own = new Set(found.flatMap((f) => [...(f.old?.contract?.files ?? []), ...(f.old ? [f.old.path] : [])]));
  const readers = a.reader.readersOf(wants, own);
  const callsNow = callersIn(b, [...b.eps.values(), ...found.filter((f) => !f.now).map((f) => f.old!)]);
  const callsThen = callersIn(a, [...a.eps.values()]);
  for (const f of found) {
    const e = (f.now ?? f.old)!;
    const changes = f.drafts.map(({ field, ...d }): ApiChange => {
      const users: Use[] = [];
      const add = (path: string, line: number) => {
        if (users.some((u) => u.path === path)) return; // once per file is enough to go and look
        users.push({ path, line, screen: a.screens.get(path) ?? null, ...(d.op === "gone" ? { still: lineNaming(b.text(path), field!.name) } : {}) });
      };
      if (field) {
        for (const r of (field.decl && readers.get(field.decl)) || []) add(r.path, r.line);
        for (const c of callsThen.get(e.key) ?? []) {
          const line = lineNaming(a.text(c.path), field.name);
          if (line) add(c.path, line);
        }
      }
      return { ...d, users };
    });
    out.items.push({ endpoint: e.endpoint, names: [...new Set([...(f.old?.names ?? []), ...(f.now?.names ?? [])])], app: e.app, verdict: !f.now ? "removed" : !f.old ? "new" : "changed", changes, ...(!f.old && f.now?.contract ? { shape: shapeOf(f.now.contract), made: madeOf(f.now.contract) } : {}), callers: callsNow.get(e.key) ?? [], at: e.at, source: e.source });
  }
  out.items.sort((p, q) => p.endpoint.localeCompare(q.endpoint));
  return out;
}

// ---------------------------------------------------------------- kept between looks, and answered

const FILE = join(".codeistory", "api.json");
const VERSION = 5; // a new way of reading makes the kept one old

export interface ApiItem extends ApiDiff {
  subject: string; // "hall GET /api/rooms": what an answer is about
  print: string; // of the differences shown
  asked: string[];
  refuses: string[] | null; // it only gained reasons to refuse: the words of each (maybe none could be read)
  why: string;
  state: "open" | "agreed" | "sent back";
  by: string | null;
  note: string | null; // what was said when it was sent back
  asks: string[]; // asked of it before, and nobody has said it's done
}
export interface Apis {
  /** ready: of the code as it is. old: it changed since, or it hasn't been read. */
  state: "ready" | "old";
  error: string | null; // why it couldn't be read
  items: ApiItem[];
  same: string[];
  unread: ApiReading["unread"];
  partly: string[];
  specs: string[];
}

/** All that's different is that it can refuse for more reasons than before: what it says then. */
function refusesMore(i: ApiDiff): string[] | null {
  if (i.verdict !== "changed" || !i.changes.length || !i.changes.every((c) => c.op === "new" && /^(?:can now answer )?4\d\d\b/.test(c.text))) return null;
  return [...new Set(i.changes.flatMap((c) => [...c.text.matchAll(/["“](.+?)["”]/g)].map((m) => m[1])))];
}
function keyNow(repo: string): { key: string; base: string; touched: number } | null {
  try {
    const { base } = changeRange(repo);
    const files = appFiles(repo, base);
    return { key: createHash("sha256").update(JSON.stringify([VERSION, base, files])).digest("hex").slice(0, 16), base, touched: Object.keys(files).length };
  } catch {
    return null; // no commits yet
  }
}
interface Kept {
  key: string;
  reading: ApiReading | null;
  error: string | null;
}
function kept(repo: string): Kept | null {
  try {
    return JSON.parse(readFileSync(join(repo, FILE), "utf8")) as Kept;
  } catch {
    return null;
  }
}

/** Read the API again if the code changed since. Returns whether it had to. */
export async function refreshApi(repo: string, db?: DB): Promise<boolean> {
  const now = keyNow(repo);
  if (!now || !now.touched || kept(repo)?.key === now.key) return false;
  let k: Kept;
  try {
    k = { key: now.key, reading: await compareApi(repo, now.base, db), error: null };
  } catch (e) {
    k = { key: now.key, reading: null, error: (e as Error).message.split("\n")[0] };
  }
  mkdirSync(join(repo, ".codeistory"), { recursive: true });
  writeFileSync(join(repo, FILE), JSON.stringify(k));
  return true;
}

export function apisOf(repo: string, reqs: Covers[]): Apis {
  const now = keyNow(repo);
  const none: Apis = { state: "ready", error: null, items: [], same: [], unread: [], partly: [], specs: [] };
  if (!now?.touched) return none;
  const k = kept(repo);
  if (!k || k.key !== now.key) return { ...none, state: "old" };
  if (!k.reading) return { ...none, error: k.error };
  const answers = loadApiAnswers(repo);
  const rank = (i: ApiItem) => (i.state === "open" ? 0 : 2) + (i.asked.length ? 1 : 0);
  return { ...none, ...k.reading, items: k.reading.items.map((d) => itemOf(d, reqs, answers)).sort((x, y) => rank(x) - rank(y)) };
}

function itemOf(d: ApiDiff, reqs: Covers[], answers: Map<string, Answered<ApiAnswer>>): ApiItem {
  const subject = d.app ? `${d.app} ${d.endpoint}` : d.endpoint;
  const of = (made: string[]) => createHash("sha256").update(JSON.stringify([d.verdict, ...d.changes.map((c) => c.text).sort(), ...made])).digest("hex").slice(0, 16);
  const print = of(d.made ? [d.made] : []);
  const covering = reqs.filter((r) => r.flows.some((f) => d.names.includes(f.name)));
  const asked = askers(covering, d.verdict === "new", d.names);
  const { last: a, asks } = answers.get(subject) ?? { last: null, asks: [] };
  // an answer from before a new endpoint's contract was part of it: agreeing is asked for again, but what was sent back
  // isn't put right by that
  const holds = a?.after === print || (a?.decision === "sent back" && !!d.made && a.after === of([]));
  const ids = covering.map((r) => r.id).join(", ");
  return {
    ...d,
    subject,
    print,
    asked: asked.map((r) => r.id),
    refuses: refusesMore(d),
    why: asked.length ? partOf(asked) : covering.length ? `${ids} cover${covering.length === 1 ? "s" : ""} this endpoint, and ${covering.length === 1 ? "its" : "their"} words didn't change` : "No requirement covers this endpoint",
    state: holds ? a!.decision : "open",
    by: holds ? a!.by : null,
    note: holds && a!.decision === "sent back" ? (a!.note ?? null) : null,
    asks: asks.map((x) => x.note).filter((n) => !holds || a!.decision === "agreed" || n !== a!.note),
  };
}

/** What a person says about one endpoint's differences, as they were on the page (`print`). */
export function decideApi(repo: string, db: DB, b: { subject: string; print: string | null; decision: string; note?: string; met?: string[] }): ApiItem {
  if (b.decision !== "agreed" && b.decision !== "sent back") throw new UserError("decision is agreed or sent back");
  const note = (b.note ?? "").trim();
  if (b.decision === "sent back" && !note) throw new UserError("say what's wrong: it's the agent's next instruction");
  const read = () => gitlog.oneLook(() => apisOf(repo, coversOf(repo, coverage(repo, db).reqs.map((r) => ({ ...r, file: r.path, flows: r.flowsFound }))).covers));
  const s = read();
  if (s.state !== "ready") throw new UserError("The code changed since the API was read: reload the page and look again.");
  const item = s.items.find((x) => x.subject === b.subject);
  if (!item || item.print !== b.print) throw new UserError("This endpoint changed since you opened the page: reload it and look again.");
  recordApi(repo, { subject: item.subject, for: item.asked, changes: [...item.changes.map((c) => c.text), ...(item.shape ?? [])], after: item.print, decision: b.decision, ...(note ? { note } : {}), ...((b.decision === "agreed" && (item.asks.length || item.note)) || b.met?.length ? { met: (b.met ?? []).filter((n) => item.asks.includes(n)) } : {}) });
  return read().items.find((x) => x.subject === b.subject)!;
}
