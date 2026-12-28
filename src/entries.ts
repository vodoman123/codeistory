/**
 * Entry points per app (#31): where execution starts, so end-to-end flows have a beginning.
 *
 * Two sources, both exact: what the parser saw in the code (route registrations, serve() calls, decorators,
 * `__main__` blocks; parse.ts) and what file-routing frameworks imply from paths (Next.js `route.ts` and
 * `page.tsx`, the `pages/` directory, Expo Router screens) plus package metadata (`bin`, console scripts).
 * A library with none of these gets its exported API as entry points. Nothing is guessed: an unknown
 * framework falls back to exports, never to a heuristic.
 */

import { appOf, type App } from "./apps.ts";
import { moduleKey, type LinkIndex } from "./links.ts";
import type { FileFacts } from "./parse.ts";

export interface Entry {
  app: string;
  kind: "route" | "screen" | "handler" | "cli" | "job" | "api" | "tool" | "procedure";
  label: string;
  path: string;
  line: number;
  targetId: string | null; // the function the flow starts at, when it's a named, indexed function
  span: [number, number] | null; // the handler's lines when it's inline (or the whole module for scripts)
  module: boolean; // the entry runs a file's top level (a bin script)
  url?: string | null; // "GET /api/v1/items/{id}": the label with the prefixes its router is mounted under (#59)
  platforms?: string[] | null; // a Swift screen: the Apple platforms it's shown on (from #if os() guards); null: all
}

/** The platforms a line of a Swift file builds for: the innermost #if os() block around it; null outside any. */
export function guardAt(ff: FileFacts | undefined, line: number): string[] | null {
  let best: [number, number, string[]] | null = null;
  for (const g of ff?.guards ?? []) if (g[0] <= line && g[1] >= line && (!best || g[1] - g[0] < best[1] - best[0])) best = g;
  return best ? best[2] : null;
}

const meet = (a: string[] | null, b: string[] | null) => (a === null ? b : b === null ? a : a.filter((x) => b.includes(x)));
const join = (a: string[] | null, b: string[] | null) => (a === null || b === null ? null : [...new Set([...a, ...b])]);

const HTTP_VERBS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const NOT_SCREENS = /(^|\/)(_layout|layout|loading|error|not-found|template|default|global-error|\+html|\+not-found|_app|_document|_error|middleware)\.[jt]sx?$/;

/**
 * A Remix / React Router flat-routes file, relative to app/routes and without its extension, as a URL; null for
 * a layout. "_recipient+/sign.$token+/_index" → "/sign/:token"; "o.$orgUrl.settings.billing" →
 * "/o/:orgUrl/settings/billing". Segments starting with "_" are pathless; "$" alone is a splat.
 */
export function remixUrl(rel: string): string | null {
  const name = rel
    .split("/")
    .map((s) => s.replace(/\+$/, ""))
    .join(".");
  const segs = name.split(".").filter(Boolean);
  if (segs.at(-1) === "_layout" || segs.at(-1) === "layout") return null;
  if (segs.at(-1) === "route" || segs.at(-1) === "_index" || segs.at(-1) === "index") segs.pop();
  const parts = segs
    .filter((s) => !s.startsWith("_"))
    .map((s) => (s === "$" ? "*" : s.startsWith("$") ? `:${s.slice(1)}` : s.replace(/_$/, "").replace(/^\((.+)\)$/, "$1?")));
  return "/" + parts.join("/");
}

/** The platform a screen's file is for, as people say it. */
export function platformOf(path: string): string {
  if (/\.kts?$/.test(path)) return /(^|\/)android(\/|$)|androidMain/i.test(path) ? "Android" : "Kotlin";
  if (/\.swift$/.test(path)) return /tvos/i.test(path) ? "tvOS" : /macos/i.test(path) ? "macOS" : "iOS";
  return /\.[jt]sx$/.test(path) ? "web" : path.split("/")[0];
}

/** A view type as a screen's name: HomeView → Home, PlayersSheet → Players sheet, TVScreenView → TV screen. */
export function screenName(type: string): string {
  const base = type.replace(/(View|Screen)$/, "") || type;
  const words = base.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(" ");
  return words.map((w, i) => (i && !/^[A-Z0-9]+$/.test(w) ? w.toLowerCase() : w)).join(" ");
}

/** "app/(tabs)/event/[id].tsx" → "/event/[id]"; "app/index.tsx" → "/". */
export function routeFromPath(rel: string): string {
  const parts = rel
    .replace(/\.[jt]sx?$/, "")
    .split("/")
    .filter((p) => p && !/^\(.*\)$/.test(p) && !p.startsWith("@")); // (groups) and @parallel slots don't appear in URLs
  if (parts.at(-1) === "index" || parts.at(-1) === "page" || parts.at(-1) === "route") parts.pop();
  return "/" + parts.join("/");
}

export function collectEntries(apps: App[], facts: Map<string, FileFacts>, links: LinkIndex): Entry[] {
  const out: Entry[] = [];
  const idAt = (path: string, name?: string, span?: [number, number]): string | null => {
    const ids = links.idsOf(path);
    const fns = links.facts(path)?.functions ?? [];
    if (span) {
      const i = fns.findIndex((f) => f.start === span[0] && f.end === span[1]);
      if (i >= 0) return ids[i];
      // `const handler = async (c) => {…}` is indexed with the declarator's span: look for one that contains it
      const j = fns.findIndex((f) => f.start <= span[0] && f.end >= span[1] && !f.nested);
      if (j >= 0 && fns[j].end - fns[j].start - (span[1] - span[0]) <= 1) return ids[j];
    }
    if (name?.includes(".")) {
      // a method, by its qualified name in this file (CheckoutComplete.perform_mutation)
      const k = fns.findIndex((f) => f.name === name);
      if (k >= 0) return ids[k];
    }
    if (name) {
      const hits = links.resolve(path, name);
      if (hits.length === 1) return hits[0].id;
    }
    return null;
  };
  const appName = (path: string) => appOf(apps, path)?.name ?? "";
  // SwiftUI views and Compose screens are found where they're presented (a sheet, a switch over routes, a nav
  // destination) and listed where they're defined, once, however many places present them
  const screens = new Map<string, Entry>();
  const sites = new Map<string, { path: string; line: number }[]>(); // where each screen is presented

  // a script that drives a browser (Playwright, Puppeteer) is a test helper: its servers and routes are fakes
  const drivesBrowser = (ff: FileFacts) => ff.imports.some((i) => /(^|\/)(@playwright\/test|playwright|playwright-core|puppeteer|puppeteer-core)(\/|$)/.test(i));
  for (const [path, ff] of facts) {
    if (ff.isTest || drivesBrowser(ff)) continue;
    const app = appName(path);
    // 1. What the code registers.
    for (const e of ff.entries ?? []) {
      if (e.present) {
        const hits = links.resolve(path, e.present).filter((h) => h.fn.kind === "component" && !h.fn.nested);
        if (hits.length !== 1) continue; // not a view of this repo's, or ambiguous: never guessed
        const h = hits[0];
        sites.set(h.id, [...(sites.get(h.id) ?? []), { path, line: e.line }]);
        const seen = screens.get(h.id);
        if (seen) {
          if (e.route && !seen.url) seen.url = e.route;
          continue;
        }
        const s: Entry = { app: appName(h.path), kind: "screen", label: `screen ${screenName(e.present)}`, path: h.path, line: h.fn.start, targetId: h.id, span: null, module: false, url: e.route ?? null };
        screens.set(h.id, s);
        out.push(s);
        continue;
      }
      out.push({ app, kind: e.kind, label: e.label, path, line: e.line, targetId: e.block ? null : idAt(path, e.target, e.span), span: e.span ?? null, module: !!e.block });
    }
    // 2. What file routing implies.
    const nextApp = /(?:^|\/)(?:src\/)?app\/(.*)$/.exec(path);
    const pagesDir = /(?:^|\/)(?:src\/)?pages\/(.*)$/.exec(path);
    const exported = ff.functions.filter((f) => f.exported && !f.nested);
    const fw = appOf(apps, path)?.framework ?? null;
    const remixRoute = fw === "remix" ? /(?:^|\/)app\/routes\/(.*)\.[jt]sx?$/.exec(path) : null;
    if (remixRoute) {
      // Remix / React Router file routes (flat routes, and remix-flat-routes' "folder+/" hybrid): the page, its
      // loader (what a GET loads) and its action (what a form POST does).
      const url = remixUrl(remixRoute[1]);
      if (url !== null) {
        const d = ff.defaultExport;
        if (d && /\.[jt]sx$/.test(path)) out.push({ app, kind: "screen", label: `screen ${url}`, path, line: d.start, targetId: idAt(path, d.name, [d.start, d.end]), span: [d.start, d.end], module: false });
        for (const [fn, verb] of [["loader", "GET"], ["action", "POST"]] as const) {
          const f = exported.find((x) => x.name === fn);
          if (f) out.push({ app, kind: "route", label: `${verb} ${url}`, path, line: f.start, targetId: idAt(path, fn), span: null, module: false });
        }
      }
    } else if (fw === "remix" || (fw === "next" && nextApp && !/(^|\/)(page|route)\.[jt]sx?$/.test(path))) {
      // the rest of a Remix app, and a Next.js app's components: not routes
    } else if (nextApp && /(^|\/)route\.[jt]s$/.test(path)) {
      for (const f of exported.filter((f) => HTTP_VERBS.includes(f.name))) {
        out.push({ app, kind: "route", label: `${f.name} ${routeFromPath(nextApp[1])}`, path, line: f.start, targetId: idAt(path, f.name), span: null, module: false });
      }
    } else if (ff.defaultExport && (/\.[jt]sx$/.test(path) || (fw === "next" && !!pagesDir?.[1].startsWith("api/"))) && !NOT_SCREENS.test(path) && (nextApp || pagesDir)) {
      const rel = (nextApp ?? pagesDir)![1];
      const isApi = !!pagesDir && rel.startsWith("api/");
      const d = ff.defaultExport;
      out.push({
        app,
        kind: isApi ? "route" : "screen",
        label: isApi ? `ANY ${routeFromPath(rel)}` : `screen ${routeFromPath(rel)}`,
        path,
        line: d.start,
        targetId: idAt(path, d.name, [d.start, d.end]),
        span: [d.start, d.end],
        module: false,
      });
    }
    // 3. Serverless conventions: an exported `handler` (AWS Lambda), `export default { fetch }` (Workers).
    if (exported.some((f) => f.name === "handler") && !(ff.entries ?? []).length && !out.some((e) => e.path === path && e.kind === "route")) {
      const f = exported.find((f) => f.name === "handler")!;
      out.push({ app, kind: "handler", label: "handler", path, line: f.start, targetId: idAt(path, "handler"), span: null, module: false });
    }
    if (ff.defaultExport?.fetch) {
      out.push({ app, kind: "handler", label: "fetch", path, line: ff.defaultExport.start, targetId: idAt(path, "fetch"), span: null, module: false });
    }
  }

  // 4. Package metadata: bin scripts and console scripts.
  const pathOfKey = new Map<string, string>();
  for (const p of facts.keys()) pathOfKey.set(moduleKey(p), p);
  for (const a of apps) {
    // A bin that dispatches to commands is just the doorway: each command is its own entry already, named the way
    // you'd type it ("cis card"), after the program's shortest name.
    const commands = out.filter((e) => e.app === a.name && e.kind === "cli" && e.label.startsWith("command "));
    if (commands.length) {
      const bin = [...a.bins].filter((b) => b.module && pathOfKey.get(b.module)).sort((x, y) => x.name.length - y.name.length)[0];
      if (bin) for (const e of commands) e.label = `${bin.name} ${e.label.slice("command ".length)}`;
      continue;
    }
    const seen = new Set<string>();
    for (const b of a.bins) {
      const path = b.module ? pathOfKey.get(b.module) : undefined;
      if (!path) continue;
      if (seen.has(`${path}#${b.func ?? ""}`)) continue; // two names for the same program (cis, codeistory)
      seen.add(`${path}#${b.func ?? ""}`);
      const lines = Math.max(1, ...(facts.get(path)?.functions ?? []).map((f) => f.end));
      out.push({
        app: a.name,
        kind: "cli",
        label: `cli ${b.name}`,
        path,
        line: 1,
        targetId: b.func ? idAt(path, b.func) : null,
        span: b.func ? null : [1, lines],
        module: !b.func,
      });
    }
  }

  // 5. A library with no entries: its exported API, most-called first.
  for (const a of apps) {
    if (out.some((e) => e.app === a.name)) continue;
    // code shared inside the repo (supabase/functions/_shared, a package the apps depend on) is reached through
    // the apps' own flows; it isn't an API anyone calls from outside
    if (/(^|\/)_[^/]*$/.test(a.dir) || apps.some((o) => o !== a && o.dependsOn.includes(a.name))) continue;
    const api: Entry[] = [];
    for (const [path, ff] of facts) {
      if (ff.isTest || appOf(apps, path) !== a) continue;
      ff.functions.forEach((f, i) => {
        if (f.exported && !f.nested && f.kind !== "method") {
          api.push({ app: a.name, kind: "api", label: `api ${f.name}()`, path, line: f.start, targetId: links.idsOf(path)[i], span: null, module: false });
        }
      });
    }
    out.push(...api.slice(0, 200));
  }

  // an HTML page another file names ("phone.html" in a web view, a server's sendFile, an asset): a screen, run
  // from its scripts' top level
  // (named by the app's own code: not by test helpers, browser-driving scripts or build scripts)
  const named: string[] = [];
  for (const [p, ff] of facts) if (!ff.isTest && !drivesBrowser(ff) && !/\.html?$/i.test(p) && !/(^|\/)(scripts?|tools)\//.test(p)) named.push(...(ff.pageRefs ?? []).map((r) => r.toLowerCase()));
  for (const [p, ff] of facts) {
    const base = p.split("/").pop()!;
    const lp = p.toLowerCase();
    if (!/\.html?$/i.test(p) || ff.isTest || !named.some((r) => lp === r || lp.endsWith("/" + r))) continue;
    const name = base.replace(/\.html?$/i, "").replace(/[-_]+/g, " ");
    const last = Math.max(1, ...ff.functions.map((f) => f.end));
    out.push({ app: appName(p), kind: "screen", label: `screen ${name.charAt(0).toUpperCase()}${name.slice(1)} (web page)`, path: p, line: 1, targetId: null, span: [1, last], module: true });
  }

  // Swift screens' platforms: their own #if os() guard, met with where they're presented (a site's guard, met with
  // the platforms of the screen that site is in), until nothing changes: the app's tvOS branch shows Home, Home
  // presents Players, so Players is tvOS
  const swiftScreens = [...screens.entries()].filter(([, e]) => e.path.endsWith(".swift"));
  for (const [id, e] of swiftScreens) e.platforms = guardAt(facts.get(e.path), e.line);
  const screenAt = (path: string, line: number) => {
    for (const [id, e] of swiftScreens) {
      const f = links.facts(e.path)?.functions.find((x) => links.idsOf(e.path)[links.facts(e.path)!.functions.indexOf(x)] === id);
      if (e.path === path && f && f.start <= line && f.end >= line) return e;
    }
    return null;
  };
  for (let round = 0; round < 8; round++) {
    let changed = false;
    for (const [id, e] of swiftScreens) {
      let from: string[] | null | undefined;
      for (const s of sites.get(id) ?? []) {
        const there = meet(guardAt(facts.get(s.path), s.line), screenAt(s.path, s.line)?.platforms ?? null);
        from = from === undefined ? there : join(from, there);
      }
      const next = from === undefined ? e.platforms ?? null : meet(guardAt(facts.get(e.path), e.line), from);
      if (JSON.stringify(next) !== JSON.stringify(e.platforms ?? null)) {
        e.platforms = next;
        changed = true;
      }
    }
    if (!changed) break;
  }

  // one screen name in two places (a SwiftUI and a Compose "Room"): say which platform, so a person can pick
  const byLabel = new Map<string, Entry[]>();
  for (const e of out) if (e.kind === "screen" && e.label.startsWith("screen ")) byLabel.set(`${e.app}\t${e.label}`, [...(byLabel.get(`${e.app}\t${e.label}`) ?? []), e]);
  for (const same of byLabel.values()) {
    if (new Set(same.map((e) => e.path)).size < 2) continue;
    for (const e of same) e.label = `${e.label} (${e.platforms?.length === 1 ? e.platforms[0] : platformOf(e.path)})`;
    const still = new Map<string, Entry[]>();
    for (const e of same) still.set(e.label, [...(still.get(e.label) ?? []), e]);
    for (const dup of still.values()) if (dup.length > 1) for (const e of dup) e.label = `${e.label.slice(0, -1)}, ${e.path.split("/").pop()})`;
  }

  const order = { route: 0, screen: 1, procedure: 2, handler: 3, job: 4, cli: 5, tool: 6, api: 7 };
  out.sort((x, y) => x.app.localeCompare(y.app) || order[x.kind] - order[y.kind] || x.label.localeCompare(y.label) || x.path.localeCompare(y.path));
  return out;
}
