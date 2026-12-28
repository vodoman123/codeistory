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

/**
 * "/sign/:token" or "/envelope/{id}" as patterns for a test's path, where ${…} or {…} became "X". A leading X can
 * stand for the start of the URL (f"{settings.API_V1_STR}/items/{id}" is /api/v1/items/{id}), as long as what's
 * left has a literal segment: "X/{id}" alone would match any route.
 */
function pathPatterns(p: string): { rx: RegExp; score: number }[] {
  const segs = p.replace(/\/$/, "").split("/").slice(1);
  const param = (seg: string) => /^[:{[$*]|^\(.*\)$/.test(seg);
  const part = (seg: string) => (param(seg) ? "[^/]+" : seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // score: literal segments matched first (/users/me beats /users/{user_id}), then the less X stands for
  const score = (rest: string[], k: number) => rest.filter((x) => !param(x)).length * 100 - k;
  const out = [{ rx: new RegExp(`(^|X)/${segs.map(part).join("/")}/?$`), score: score(segs, 0) }];
  for (let k = 1; k < segs.length; k++) {
    const rest = segs.slice(k);
    if (rest.some((x) => !param(x))) out.push({ rx: new RegExp(`^X/${rest.map(part).join("/")}/?$`), score: score(rest, k) });
  }
  return out;
}
/** How well a test's path matches an entry's: 0 for no match. */
export const matchScore = (p: string, s: string) => Math.max(0, ...pathPatterns(p).filter((x) => x.rx.test(s)).map((x) => x.score + 1000));

export interface EntryTest {
  app: string;
  label: string;
  path: string; // the entry's file
  test: string;
}

/** The function that answers each address, with the tests that ask for it. Mount points and the like have none of their own. */
export function httpTestsByFn(links: EntryTest[], entries: Entry[]): Map<string, string[]> {
  const fn = new Map(entries.filter((e) => e.targetId).map((e) => [`${e.app}\t${e.label}\t${e.path}`, e.targetId!]));
  const out = new Map<string, string[]>();
  for (const l of links) {
    const id = fn.get(`${l.app}\t${l.label}\t${l.path}`);
    if (id) out.set(id, [...new Set([...(out.get(id) ?? []), l.test])]);
  }
  return out;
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
    const [verb, path = ""] = (e.url ?? e.label).split(" ");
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
    for (const m of src.matchAll(/[`'"]((?:\$?\{[^}]*\})?\/[^`'"\s]{1,120})[`'"]/g)) {
      const s = m[1].replace(/\$?\{[^}]*\}/g, "X").replace(/\?.*$/, "");
      if (!s.includes("/")) continue;
      const pathOf = (e: Entry) => (e.url ?? e.label).replace(/^\S+ /, "");
      // X/items/ matches the API's /api/v1/items/ and the frontend's /items page: keep the ones nearest the test
      const near = (e: Entry) => {
        const a = e.path.split("/"), b = test.split("/");
        let i = 0;
        while (i < a.length - 1 && i < b.length - 1 && a[i] === b[i]) i++;
        return i;
      };
      let hits = routes.filter((e) => matchScore(pathOf(e), s) > 0);
      const best = Math.max(0, ...hits.map(near));
      if (new Set(hits.map(pathOf)).size > 1) hits = hits.filter((e) => near(e) === best);
      const top = Math.max(0, ...hits.map((e) => matchScore(pathOf(e), s)));
      if (new Set(hits.map(pathOf)).size > 1) hits = hits.filter((e) => matchScore(pathOf(e), s) === top);
      const paths = new Set(hits.map(pathOf));
      if (hits.length && paths.size === 1) for (const h of hits) link(h, test);
      for (const o of openapi) {
        if (!(matchScore(o.path, s) > 0)) continue;
        const file = metaUse.get(o.metaName);
        const e = file ? procs.find((x) => x.path === file) : undefined;
        if (e) link(e, test);
      }
    }
  }
  return out;
}
