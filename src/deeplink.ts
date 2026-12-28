/**
 * Deep links into the page: "how does X work?" answered with a link that opens the section showing it, its
 * flow, the step that is X highlighted, and the screenshot or live response beside it.
 *
 * A target is an entry point (its label or chart key), a search ref (a chart box), a function (id or name), or
 * words to search for. A function opens the flow that reaches it: a chart box that cites its lines if there is
 * one (so the step is highlighted), else the entry whose calls reach it in the fewest steps, preferring entries
 * with a screenshot. A function no entry reaches opens its file.
 *
 * The URL is the running `cis serve` when there is one (it writes .codeistory/serve.json), else the static
 * page `cis view` writes, rebuilt when the index is newer than it.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chartKey } from "./chart.ts";
import { rankPlaces } from "./ask.ts";
import { buildSearch } from "./search.ts";
import { loadShots, type Shot } from "./shots.ts";
import { UserError, type DB } from "./store.ts";
import { isTestPath } from "./parse.ts";
import { matchEntries } from "./views.ts";

export interface DeepLink {
  url: string;
  /** What the link opens, in words: `flow "activity MainActivity", step "Loads the fonts"`. */
  opens: string;
  kind: "step" | "flow" | "function";
  /** What the opened section shows beside the flow: a screenshot, an API response, or nothing captured yet. */
  shows: "screenshot" | "response" | null;
  /** How many screenshots the section shows (UI-test screenshots can be several). */
  screenshots?: number;
  /** For a function reached through calls: the chain from the entry's function to it. */
  via?: string[];
  /** Ids the target could also mean, when it was ambiguous and the first was taken. */
  alsoMatches?: string[];
  /** For words: whether the first is clearly the best. When it isn't, `candidates` holds the top choices. */
  sure?: boolean;
  candidates?: { url?: string; hash?: string; opens: string; shows: DeepLink["shows"] }[];
  /** For words: which of them the place matched. */
  matched?: string[];
}

interface Entry {
  app: string;
  kind: string;
  span_start?: number | null;
  span_end?: number | null;
  module?: number;
  label: string;
  path: string;
  target_id: string | null;
}

const SERVE_FILE = join(".codeistory", "serve.json");

/** `cis serve` records where it listens, so links can point at the live page. */
export function recordServe(repo: string, port: number): () => void {
  const file = join(repo, SERVE_FILE);
  mkdirSync(join(repo, ".codeistory"), { recursive: true });
  writeFileSync(file, JSON.stringify({ port, pid: process.pid }));
  const clear = () => {
    try {
      if (JSON.parse(readFileSync(file, "utf8")).pid === process.pid) rmSync(file);
    } catch {}
  };
  process.once("exit", clear);
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => (clear(), process.exit(130)));
  return clear;
}

function liveServe(repo: string): number | null {
  try {
    const { port, pid } = JSON.parse(readFileSync(join(repo, SERVE_FILE), "utf8"));
    process.kill(pid, 0); // throws when the process is gone
    return Number(port);
  } catch {
    return null;
  }
}

/** The page's address for a hash: the live server's /map, or the static view.html (rebuilt if stale). */
export async function pageUrl(repo: string, db: DB, hash: string, opts: { build?: boolean } = {}): Promise<string> {
  const port = liveServe(repo);
  if (port) return `http://127.0.0.1:${port}/map#${hash}`;
  const file = join(repo, ".codeistory", "view.html");
  if (opts.build !== false) {
    const indexed = statSync(join(repo, ".codeistory", "index.db"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    const viewed = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    const shot = statSync(join(repo, ".codeistory", "shots", "manifest.json"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (!existsSync(file) || viewed < indexed || viewed < shot) {
      const { buildView, writeView } = await import("./viewer.ts");
      writeView(repo, (await buildView(repo, db, {})).html);
    }
  }
  // macOS drops a file URL's #fragment when a terminal click or `open` hands it to the browser, so the link is a
  // small page per target that forwards to view.html#<hash>: its own address has no fragment to lose.
  const dir = join(repo, ".codeistory", "links");
  mkdirSync(dir, { recursive: true });
  const fwd = join(dir, `${createHash("sha1").update(hash).digest("hex").slice(0, 12)}.html`);
  const to = JSON.stringify(`../view.html#${hash}`).replace(/</g, "\\u003c");
  writeFileSync(fwd, `<!DOCTYPE html><meta charset="utf-8"><title>codeistory</title><script>location.replace(${to})</script><a href=${JSON.stringify(`../view.html#${hash}`).replace(/</g, "&lt;")}>Open</a>\n`);
  return pathToFileURL(fwd).href;
}

const shotKey = (app: string, label: string, path: string) => `${app}\t${label}\t${path}`;

function shotCount(s: Shot | undefined): number {
  return s ? Math.max(s.gallery?.length ?? 0, s.image ? 1 : 0) : 0;
}

function shows(s: Shot | undefined): DeepLink["shows"] {
  if (!s) return null;
  if (s.image) return "screenshot";
  return s.status !== null ? "response" : null;
}

/** Where a target opens, as the page's hash and a description; no URL yet. */
export function resolveLink(repo: string, db: DB, target: string): Omit<DeepLink, "url"> & { hash: string } {
  const t = target.trim();
  if (!t) throw new UserError("say what to link to: a function, an entry point, or words to search for");
  const entries = db.prepare("SELECT app, kind, label, path, target_id, span_start, span_end, module FROM entries").all() as unknown as Entry[];
  const shotBy = new Map(loadShots(repo).map((s) => [shotKey(s.app, s.label, s.path), s]));
  const keyOf = (e: Entry) => chartKey(db, e.app, e.label, e.path);
  const entryOfKey = (key: string) => entries.find((e) => keyOf(e) === key);
  const shotOfKey = (key: string) => {
    const e = entryOfKey(key);
    return e ? shotBy.get(shotKey(e.app, e.label, e.path)) : undefined;
  };
  const boxName = (ref: string) => (db.prepare("SELECT name FROM search WHERE kind = 'box' AND ref = ?").get(ref) as { name: string } | undefined)?.name;
  const label = (key: string) => key.replace(/^entry:[^:]*:/, "");

  const flowLink = (ref: string): Omit<DeepLink, "url"> & { hash: string } => {
    const [key, box] = ref.split("#");
    const name = box ? boxName(ref) : undefined;
    const shot = shotOfKey(key);
    return { hash: `go=${encodeURIComponent(ref)}`, kind: box ? "step" : "flow", opens: `flow "${label(key)}"${name ? `, step "${name}"` : ""}`, shows: shows(shot), ...(shotCount(shot) ? { screenshots: shotCount(shot) } : {}) };
  };

  // an entry's chart key or a box ref, as `search` and the page name them
  if (/^entry:/.test(t)) {
    if (!entryOfKey(t.split("#")[0])) throw new UserError(`no entry point '${t.split("#")[0]}' in the index`);
    return flowLink(t);
  }
  // an entry point by its label: "POST /checkout", "activity MainActivity"
  const byLabel = matchEntries(entries as any, t) as unknown as Entry[];
  if (byLabel.length) {
    // several screens of one name (each platform's "Room"): the one with a screenshot first, the others offered
    const sorted = byLabel.sort((a, b) => Number(!!shotBy.get(shotKey(b.app, b.label, b.path))) - Number(!!shotBy.get(shotKey(a.app, a.label, a.path))));
    const l = flowLink(keyOf(sorted[0]));
    return sorted.length > 1 ? { ...l, alsoMatches: sorted.slice(1).map((e) => e.label) } : l;
  }

  // a function by id or name; else the best search hit
  let fid: string | undefined;
  let alsoMatches: string[] | undefined;
  const exact = exactFunctions(db, t);
  if (exact.length) {
    fid = exact[0];
    if (exact.length > 1) alsoMatches = exact.slice(1, 11);
  } else {
    // words: the places that answer them, each opened where it's shown; one destination per flow
    if (!db.prepare("SELECT 1 FROM search LIMIT 1").get()) buildSearch(repo, db);
    const places = rankPlaces(db, t, 40);
    if (!places.length) throw new UserError(`nothing in the index matches '${t}'`);
    const seen = new Map<string, { link: Omit<DeepLink, "url"> & { hash: string }; score: number; full: boolean; step: boolean }>();
    for (const p of places) {
      const link = p.kind === "fn" ? functionLink(db, p.ref, entries, keyOf, shotBy, flowLink) : p.kind === "branch" ? branchLink(db, p, entries, keyOf, shotBy, flowLink) : flowLink(p.ref);
      const dest = link.hash.replace(/&fn=.*$/, "").replace(/#.*$/, "");
      const key = p.kind === "branch" ? link.hash : dest; // two branches of one flow are two different steps
      if (!seen.has(key)) seen.set(key, { link: { ...link, matched: p.matched }, score: p.score, full: p.full, step: p.kind === "branch" || p.kind === "box" });
    }
    const ranked = [...seen.values()];
    const [top, next] = ranked;
    // sure only when the best answers every word where it counts (its name, doc or summary) and is clearly ahead;
    // otherwise the choices are part of the answer
    // …and only when a screen or route reaches it: a function nothing reaches is a choice, never the answer
    const sure = top.full && top.link.opens.startsWith("flow ") && (!next || top.score >= next.score * 1.3);
    if (sure) return { ...top.link, sure: true };
    // the choices: the best two, and the best step inside a function when the functions crowd it out
    const choices = ranked.slice(0, 3);
    const step = ranked.find((r) => r.step && r.link.opens.startsWith("flow ")) ?? ranked.find((r) => r.step); // one a screen or route reaches, first
    if (step && !choices.includes(step)) choices[2] = step;
    return { ...top.link, sure: false, candidates: choices.map((r) => ({ hash: r.link.hash, opens: r.link.opens, shows: r.link.shows })) };
  }
  return { ...functionLink(db, fid!, entries, keyOf, shotBy, flowLink), ...(alsoMatches ? { alsoMatches } : {}) };
}

/** Functions a target names exactly (id, path::name, name, bare name), code before tests. Words aren't names. */
function exactFunctions(db: DB, t: string): string[] {
  if (/\s/.test(t.replace(/^\S+::/, ""))) return [];
  const want = t.replace(/\(\)$/, "");
  for (const [sql, arg] of [
    ["SELECT id, path FROM functions WHERE id = ?", want],
    ["SELECT id, path FROM functions WHERE path || ':' || name = ?", want.replace("::", ":")],
    ["SELECT id, path FROM functions WHERE name = ?", want],
    ["SELECT id, path FROM functions WHERE short = ?", want],
  ] as const) {
    const rows = db.prepare(sql + " ORDER BY path, start").all(arg) as { id: string; path: string }[];
    if (rows.length) return rows.sort((a, b) => Number(isTestPath(a.path)) - Number(isTestPath(b.path))).map((r) => r.id);
  }
  return [];
}

/** A branch inside a function (kind is "join" in render()): its function's flow, with the branch's line marked. */
function branchLink(db: DB, p: { ref: string; name: string; line: number }, entries: Entry[], keyOf: (e: Entry) => string, shotBy: Map<string, Shot>, flowLink: (ref: string) => Omit<DeepLink, "url"> & { hash: string }): Omit<DeepLink, "url"> & { hash: string } {
  const fid = p.ref.replace(/@\d+$/, "");
  const step = (db.prepare("SELECT meaning FROM search WHERE kind = 'branch' AND ref = ?").get(p.ref) as { meaning: string } | undefined)?.meaning ?? p.name;
  const l = functionLink(db, fid, entries, keyOf, shotBy, flowLink);
  const fnName = fid.split("::").at(-1)!;
  return { ...l, kind: "step", hash: `${l.hash.includes("fn=") ? l.hash : `${l.hash}&fn=${encodeURIComponent(fid)}`}&line=${p.line}`, opens: `${l.opens.replace(/, which (reaches|defines) .*$/, "")}, step "${step}" in ${fnName}()` };
}

function functionLink(
  db: DB,
  fid: string,
  entries: Entry[],
  keyOf: (e: Entry) => string,
  shotBy: Map<string, Shot>,
  flowLink: (ref: string) => Omit<DeepLink, "url"> & { hash: string },
): Omit<DeepLink, "url"> & { hash: string } {
  const fn = db.prepare("SELECT id, path, name, start, end FROM functions WHERE id = ?").get(fid) as { id: string; path: string; name: string; start: number; end: number } | undefined;
  if (!fn) throw new UserError(`no function '${fid}' in the index`);
  const shotOf = (e: Entry | undefined) => (e ? shotBy.get(shotKey(e.app, e.label, e.path)) : undefined);
  const entryOfKey = (key: string) => entries.find((e) => keyOf(e) === key);

  // 1. a chart box citing a line of the function: the step is highlighted. Prefer flows with a screenshot,
  //    then the shallowest box (the step itself, not a detail inside another).
  const boxes = (db.prepare("SELECT ref, line FROM search WHERE kind = 'box' AND path = ? AND line BETWEEN ? AND ?").all(fn.path, fn.start, fn.end) as { ref: string; line: number }[])
    .map((b) => ({ ...b, shot: shotOf(entryOfKey(b.ref.split("#")[0])), depth: (b.ref.split("#")[1] ?? "").split(".").length }))
    .sort((a, b) => Number(!!b.shot?.image) - Number(!!a.shot?.image) || a.depth - b.depth);
  if (boxes.length) return flowLink(boxes[0].ref);

  // 2. the entry whose calls reach it in the fewest steps (breadth-first over callees, up to 8 deep)
  const callees = new Map<string, string[]>();
  const calleesOf = (id: string) => {
    let c = callees.get(id);
    if (!c) {
      const row = db.prepare("SELECT callees FROM functions WHERE id = ?").get(id) as { callees: string | null } | undefined;
      try {
        c = JSON.parse(row?.callees ?? "[]") as string[];
      } catch {
        c = [];
      }
      callees.set(id, c);
    }
    return c;
  };
  let best: { e: Entry; via: string[] } | undefined;
  // a page or script run from its top level (an HTML page's scripts, a bin script) reaches what it defines
  for (const e of entries) {
    if (e.module && e.path === fn.path && (e.span_start ?? 1) <= fn.start && (e.span_end ?? Infinity) >= fn.start) {
      best = { e, via: [`${e.path}::(top level)`, fid] };
      break;
    }
  }
  for (const e of entries) {
    if (!e.target_id) continue;
    const prev = new Map<string, string | null>([[e.target_id, null]]);
    let frontier = [e.target_id];
    let found = e.target_id === fid;
    for (let d = 0; d < 8 && !found && frontier.length; d++) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const c of calleesOf(id)) {
          if (prev.has(c)) continue;
          prev.set(c, id);
          if (c === fid) found = true;
          next.push(c);
        }
        if (found) break;
      }
      frontier = next;
    }
    if (!found) continue;
    const via: string[] = [];
    for (let id: string | null | undefined = fid; id; id = prev.get(id)) via.unshift(id);
    const better = !best || via.length < best.via.length || (via.length === best.via.length && !!shotOf(e)?.image && !shotOf(best.e)?.image);
    if (better) best = { e, via };
  }
  const short = (id: string) => id.split("::").at(-1)! + "()";
  if (best?.via.length === 1) return flowLink(keyOf(best.e)); // the function is where this entry starts
  if (best?.via[0].endsWith("::(top level)")) {
    const key = keyOf(best.e);
    return { hash: `go=${encodeURIComponent(key)}&fn=${encodeURIComponent(fid)}`, kind: "flow", opens: `flow "${key.replace(/^entry:[^:]*:/, "")}", which defines ${fid.split("::").at(-1)}()`, shows: shows(shotOf(best.e)), ...(shotCount(shotOf(best.e)) ? { screenshots: shotCount(shotOf(best.e)) } : {}) };
  }
  if (best) {
    const key = keyOf(best.e);
    return {
      hash: `go=${encodeURIComponent(key)}&fn=${encodeURIComponent(fid)}`,
      kind: "flow",
      opens: `flow "${key.replace(/^entry:[^:]*:/, "")}", which reaches ${short(fid)}${best.via.length > 1 ? ` through ${best.via.slice(0, -1).map(short).join(" → ")}` : ""}`,
      shows: shows(shotOf(best.e)),
      ...(shotCount(shotOf(best.e)) ? { screenshots: shotCount(shotOf(best.e)) } : {}),
      via: best.via,
    };
  }
  // 3. no entry reaches it: its file, with the function picked
  return { hash: `fn=${encodeURIComponent(fid)}`, kind: "function", opens: `${short(fid)} in ${fn.path} (no entry point reaches it)`, shows: null };
}

export async function deepLink(repo: string, db: DB, target: string, opts: { build?: boolean } = {}): Promise<DeepLink> {
  const { hash, candidates, ...rest } = resolveLink(repo, db, target);
  const url = await pageUrl(repo, db, hash, opts);
  if (!candidates) return { url, ...rest };
  const choices = [];
  for (const c of candidates) choices.push({ url: c.hash === hash ? url : await pageUrl(repo, db, c.hash!, { build: false }), opens: c.opens, shows: c.shows });
  return { url, ...rest, candidates: choices };
}

export function renderLink(l: DeepLink): string {
  const out = [l.url, `  opens   ${l.opens}`];
  out.push(`  shows   ${l.shows === "screenshot" ? ((l.screenshots ?? 1) > 1 ? `${l.screenshots} screenshots` : "its screenshot") : l.shows === "response" ? "its live response" : "no screenshot yet (cis shots captures pages and API routes; cis shots --from <folder> uses your UI tests' screenshots)"}`);
  if (l.candidates?.length) {
    out.unshift("Not sure which you mean; the closest:");
    out.splice(1, out.length - 1);
    l.candidates.forEach((c, i) => out.push(`  ${i + 1}. ${c.opens}${c.shows === "screenshot" ? " (with screenshot)" : ""}`, `     ${c.url}`));
    return out.join("\n");
  }
  if (l.alsoMatches?.length) out.push(`  also    ${l.alsoMatches.length} other match${l.alsoMatches.length === 1 ? "" : "es"}: ${l.alsoMatches.slice(0, 3).join(", ")}${l.alsoMatches.length > 3 ? ", …" : ""}`);
  return out.join("\n");
}
