/**
 * Tests that drive the app from outside (#53): over HTTP, through a browser, or through a tRPC client. They call no
 * function by name, so name-based test links miss them, and an app tested end to end looks untested.
 *
 * Each test file's strings are matched to entry points:
 *   - a tRPC path ("api/trpc/envelope.distribute", `trpc.envelope.distribute.mutate`) to the procedure whose name
 *     has the same words (distributeEnvelope);
 *   - a URL path ("/sign/${token}", `${base}/envelope/create`) to a route or screen with that path, or to a tRPC
 *     procedure exposed over REST by its OpenAPI meta (`openapi: { method: 'POST', path: '/envelope/create' }`).
 * Only unambiguous matches count. A linked entry's whole flow counts as reached by an end-to-end test.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Entry } from "./entries.ts";
import type { FileFacts } from "./parse.ts";

const stem = (w: string) => w.toLowerCase().replace(/ies$/, "y").replace(/(?<!s)s$/, "");
const wordsOf = (id: string) =>
  new Set(
    id
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .map(stem)
      .filter((w) => !["route", "procedure", "handler", "mutation", "query"].includes(w)),
  );
const sameWords = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((w) => b.has(w));

/** "/sign/:token" or "/envelope/{id}" as a pattern for a test's path, where ${…} became "X". */
function pathPattern(p: string): RegExp {
  const parts = p
    .replace(/\/$/, "")
    .split("/")
    .map((seg) => (/^[:{[$*]|^\(.*\)$/.test(seg) ? "[^/]+" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  return new RegExp(`(^|X)${parts.join("/")}/?$`);
}

export interface EntryTest {
  app: string;
  label: string;
  path: string; // the entry's file
  test: string;
}

export function linkHttpTests(repo: string, facts: Map<string, FileFacts>, entries: Entry[]): EntryTest[] {
  // OpenAPI meta: which procedure serves which REST path
  const openapi: { method: string; path: string; metaName: string }[] = [];
  const metaUse = new Map<string, string>(); // meta constant → the file whose procedure uses it
  const read = (p: string) => {
    try {
      return readFileSync(join(repo, p), "utf8");
    } catch {
      return "";
    }
  };
  for (const [p, ff] of facts) {
    if (ff.isTest || !/\.(ts|tsx|js)$/.test(p)) continue;
    const src = read(p);
    if (/openapi\s*:/.test(src)) {
      for (const m of src.matchAll(/export const (\w+)\s*(?::[^=]+)?=\s*\{[\s\S]{0,200}?openapi\s*:\s*\{([\s\S]{0,400}?)\}/g)) {
        const method = /method\s*:\s*['"](\w+)['"]/.exec(m[2])?.[1];
        const path = /path\s*:\s*['"]([^'"]+)['"]/.exec(m[2])?.[1];
        if (method && path) openapi.push({ method: method.toUpperCase(), path, metaName: m[1] });
      }
    }
    if (/\.meta\(/.test(src)) for (const m of src.matchAll(/\.meta\(\s*(\w+)\s*\)/g)) metaUse.set(m[1], p);
  }
  const procs = entries.filter((e) => e.kind === "procedure");
  const byWords = (dotted: string) => {
    const w = wordsOf(dotted);
    const hits = procs.filter((e) => sameWords(wordsOf(e.label.replace(/^\w+ /, "")), w));
    return hits.length === 1 ? hits[0] : null;
  };
  // Mount points (`USE /api/trpc/*`, `ROUTE /api/v2-beta`) and the root path match almost any URL: they'd say a
  // test reached them without saying which code ran.
  const routes = entries.filter((e) => {
    if (e.kind !== "route" && e.kind !== "screen") return false;
    const [verb, path = ""] = e.label.split(" ");
    return !/^(USE|ROUTE|ALL|ANY|OPTIONS)$/.test(verb) && path !== "/" && !path.includes("*");
  });
  const out: EntryTest[] = [];
  const seen = new Set<string>();
  const link = (e: Entry, test: string) => {
    const k = `${e.app}\t${e.label}\t${e.path}\t${test}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ app: e.app, label: e.label, path: e.path, test });
  };
  for (const [test, ff] of facts) {
    if (!ff.isTest) continue;
    const src = read(test);
    if (!src) continue;
    // tRPC paths
    for (const m of src.matchAll(/api\/trpc\/([A-Za-z][\w.]*)|\btrpc\.((?:\w+\.)+)(?:mutate|query|useMutation|useQuery)\b/g)) {
      const dotted = (m[1] ?? m[2]).replace(/\.$/, "");
      const e = byWords(dotted);
      if (e) link(e, test);
    }
    // URL paths in strings, with ${…} as X
    for (const m of src.matchAll(/[`'"]((?:\$\{[^}]*\})?\/[^`'"\s]{1,120})[`'"]/g)) {
      const s = m[1].replace(/\$\{[^}]*\}/g, "X").replace(/\?.*$/, "");
      if (!s.includes("/")) continue;
      const hits = routes.filter((e) => pathPattern(e.label.replace(/^\S+ /, "")).test(s));
      const paths = new Set(hits.map((h) => h.label.replace(/^\S+ /, "")));
      if (hits.length && paths.size === 1) for (const h of hits) link(h, test);
      for (const o of openapi) {
        if (!pathPattern(o.path).test(s)) continue;
        const file = metaUse.get(o.metaName);
        const e = file ? procs.find((x) => x.path === file) : undefined;
        if (e) link(e, test);
      }
    }
  }
  return out;
}
