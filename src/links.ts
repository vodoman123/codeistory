/**
 * Cross-file links: which functions each test file reaches, and what each call resolves to.
 *
 * Incremental, because the replay updates a few files per commit across thousands of commits:
 * `set()` a file's facts (or null to delete it), then `flush()` re-resolves only the test files that
 * could have changed and returns the ids of functions whose set of tests changed.
 *
 * Resolution rule (never guess): a call resolves to a function in the same file, else in a module the
 * caller imports, else to the one function in the repo with that name. Ambiguous names stay unlinked:
 * a missing link reads as "no tests found", a wrong one as false confidence.
 *
 * This is the approximate layer. Name matching has no types, so `obj.get()` can match any exported get()
 * in an imported module; a compiler (TypeScript's, or pyright) would resolve calls exactly (#7). Even a
 * compiler can't see dependency injection, reflection, eval, generated code or calls between services;
 * those need runtime data (#14). See docs/DESIGN.md.
 */

import { posix } from "node:path";
import type { FileFacts, Fn } from "./parse.ts";

const STRIP_EXT = [".d.ts", ".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".py"];

export function moduleKey(path: string): string {
  for (const ext of STRIP_EXT) {
    if (path.endsWith(ext)) {
      path = path.slice(0, -ext.length);
      break;
    }
  }
  return path.replace(/\/(index|__init__)$/, "");
}

const lastSegment = (key: string) => key.slice(key.lastIndexOf("/") + 1);

/** Candidate module keys an import specifier could mean, before checking which exist. */
export function importCandidates(importer: string, spec: string): string[] {
  const base = posix.dirname(importer);
  const cands: string[] = [];
  if (spec.startsWith(".")) {
    if (spec.includes("/") || spec === "." || spec === "..") {
      cands.push(posix.normalize(posix.join(base, spec)));
    } else {
      // python relative: .mod or ..pkg.mod
      const dots = spec.length - spec.replace(/^\.+/, "").length;
      let up = base;
      for (let i = 0; i < dots - 1; i++) up = posix.dirname(up);
      const rest = spec.replace(/^\.+/, "");
      cands.push(rest ? posix.join(up, rest.replaceAll(".", "/")) : up);
    }
  } else if (spec.startsWith("@/") || spec.startsWith("~/")) {
    cands.push(spec.slice(2), "src/" + spec.slice(2));
  } else {
    const p = spec.includes("/") ? spec : spec.replaceAll(".", "/");
    cands.push(p, "src/" + p);
  }
  return cands.map(moduleKey);
}

/** Module keys indexed by every path suffix, so "a/b/c" is found by "c", "b/c" and "a/b/c". */
class ModuleSet {
  private count = new Map<string, number>(); // a.ts and a.tsx share a key
  private bySuffix = new Map<string, Set<string>>();

  add(key: string): boolean {
    const n = this.count.get(key) ?? 0;
    this.count.set(key, n + 1);
    if (n) return false;
    const parts = key.split("/");
    for (let i = 0; i < parts.length; i++) {
      const suf = parts.slice(i).join("/");
      let s = this.bySuffix.get(suf);
      if (!s) this.bySuffix.set(suf, (s = new Set()));
      s.add(key);
    }
    return true;
  }

  remove(key: string): boolean {
    const n = this.count.get(key) ?? 0;
    if (n > 1) {
      this.count.set(key, n - 1);
      return false;
    }
    this.count.delete(key);
    const parts = key.split("/");
    for (let i = 0; i < parts.length; i++) this.bySuffix.get(parts.slice(i).join("/"))?.delete(key);
    return n === 1;
  }

  has = (key: string) => this.count.has(key);

  /** Exact match if there is one, else every key ending in "/<cand>" (monorepo or src-layout roots). */
  match(cand: string): string[] {
    if (this.count.has(cand)) return [cand];
    return [...(this.bySuffix.get(cand) ?? [])];
  }
}

/** Resolve import specifiers against a fixed set of module keys. Used by tests and one-off callers. */
export function resolveImports(importer: string, specs: string[], keys: Set<string>): Set<string> {
  const set = new ModuleSet();
  for (const k of keys) set.add(k);
  const found = new Set<string>();
  for (const spec of specs) for (const c of importCandidates(importer, spec)) for (const k of set.match(c)) found.add(k);
  return found;
}

interface Entry {
  path: string;
  fn: Fn;
  id: string;
}

/** Function ids for a file: path::name, with @2, @3 for repeats so ids stay stable as lines shift. */
export function functionIds(path: string, functions: Fn[]): string[] {
  const seen = new Map<string, number>();
  return functions.map((fn) => {
    const base = `${path}::${fn.name}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}@${n}`;
  });
}

const add = <K, V>(m: Map<K, Set<V>>, k: K, v: V) => {
  let s = m.get(k);
  if (!s) m.set(k, (s = new Set()));
  s.add(v);
};

export class LinkIndex {
  private files = new Map<string, FileFacts>();
  private ids = new Map<string, string[]>(); // path → ids aligned with facts.functions
  private byId = new Map<string, Entry>();
  private byShort = new Map<string, Entry[]>(); // source files only
  private modules = new ModuleSet();
  private importsOf = new Map<string, Set<string>>(); // path → module keys it imports
  private importSegs = new Map<string, Set<string>>(); // path → last segments of its import candidates
  private importersBySeg = new Map<string, Set<string>>(); // segment → paths importing something ending in it
  private namesOfTest = new Map<string, Set<string>>();
  private testsByName = new Map<string, Set<string>>();
  private targetsOfTest = new Map<string, Set<string>>();
  private testsOf = new Map<string, Set<string>>();
  private dirtyNames = new Set<string>();
  private dirtyTests = new Set<string>();
  private changed = new Set<string>(); // fids whose tests changed since the last flush

  facts = (path: string) => this.files.get(path);
  idsOf = (path: string) => this.ids.get(path) ?? [];
  entry = (id: string) => this.byId.get(id);
  testedBy = (id: string) => [...(this.testsOf.get(id) ?? [])].sort();
  paths = () => this.files.keys();

  set(path: string, ff: FileFacts | null) {
    const old = this.files.get(path);
    if (old) this.unlink(path, old);
    if (!ff) {
      if (old && this.modules.remove(moduleKey(path))) this.moduleChanged(moduleKey(path));
      return;
    }
    this.files.set(path, ff);
    const ids = functionIds(path, ff.functions);
    this.ids.set(path, ids);
    ff.functions.forEach((fn, i) => {
      const e = { path, fn, id: ids[i] };
      this.byId.set(e.id, e);
      if (ff.isTest) return;
      let list = this.byShort.get(fn.short);
      if (!list) this.byShort.set(fn.short, (list = []));
      list.push(e);
      this.dirtyNames.add(fn.short);
    });
    if (ff.isTest) {
      const names = new Set(ff.fileCalls);
      for (const fn of ff.functions) for (const c of fn.calls) names.add(c);
      this.namesOfTest.set(path, names);
      for (const n of names) add(this.testsByName, n, path);
      this.dirtyTests.add(path);
    }
    if (!old && this.modules.add(moduleKey(path))) this.moduleChanged(moduleKey(path));
    this.computeImports(path);
  }

  private unlink(path: string, old: FileFacts) {
    for (const id of this.ids.get(path) ?? []) {
      const e = this.byId.get(id)!;
      this.byId.delete(id);
      if (!old.isTest) {
        // Two functions in one file can share a bare name (get() in two classes): the first pass
        // already removed both, so the list may be gone.
        const rest = (this.byShort.get(e.fn.short) ?? []).filter((x) => x.path !== path);
        if (rest.length) this.byShort.set(e.fn.short, rest);
        else this.byShort.delete(e.fn.short);
        this.dirtyNames.add(e.fn.short);
      }
    }
    if (old.isTest) {
      for (const n of this.namesOfTest.get(path) ?? []) this.testsByName.get(n)?.delete(path);
      this.namesOfTest.delete(path);
      this.setTargets(path, new Set());
      this.targetsOfTest.delete(path);
      this.dirtyTests.delete(path);
    }
    for (const seg of this.importSegs.get(path) ?? []) this.importersBySeg.get(seg)?.delete(path);
    this.importSegs.delete(path);
    this.importsOf.delete(path);
    this.files.delete(path);
    this.ids.delete(path);
  }

  private computeImports(path: string) {
    const ff = this.files.get(path)!;
    const found = new Set<string>();
    const segs = new Set<string>();
    for (const spec of ff.imports) {
      for (const c of importCandidates(path, spec)) {
        segs.add(lastSegment(c));
        for (const k of this.modules.match(c)) found.add(k);
      }
    }
    for (const seg of this.importSegs.get(path) ?? []) this.importersBySeg.get(seg)?.delete(path);
    for (const seg of segs) add(this.importersBySeg, seg, path);
    this.importSegs.set(path, segs);
    const before = this.importsOf.get(path);
    this.importsOf.set(path, found);
    const same = before && before.size === found.size && [...found].every((k) => before.has(k));
    if (!same && ff.isTest) this.dirtyTests.add(path);
  }

  /** A module appeared or vanished: files whose imports could name it re-resolve them. */
  private moduleChanged(key: string) {
    // Copy first: computeImports removes and re-adds p in this same set, and a live Set iterator
    // visits re-added entries, which loops forever.
    for (const p of [...(this.importersBySeg.get(lastSegment(key)) ?? [])]) if (this.files.has(p)) this.computeImports(p);
  }

  resolve(callerPath: string, name: string): Entry[] {
    let cands = this.byShort.get(name);
    if (!cands) return [];
    const same = cands.filter((c) => c.path === callerPath);
    if (same.length) return same;
    cands = cands.filter((c) => !c.fn.nested);
    const imports = this.importsOf.get(callerPath);
    const imported = imports ? cands.filter((c) => imports.has(moduleKey(c.path))) : [];
    if (imported.length) return imported;
    return cands.length === 1 ? cands : [];
  }

  private setTargets(test: string, next: Set<string>) {
    const prev = this.targetsOfTest.get(test) ?? new Set<string>();
    for (const id of prev) {
      if (next.has(id)) continue;
      this.testsOf.get(id)?.delete(test);
      this.changed.add(id);
    }
    for (const id of next) {
      if (prev.has(id)) continue;
      add(this.testsOf, id, test);
      this.changed.add(id);
    }
    this.targetsOfTest.set(test, next);
  }

  /** Re-resolve what changed since the last flush. Returns ids of functions whose tests changed. */
  flush(): Set<string> {
    for (const n of this.dirtyNames) for (const t of this.testsByName.get(n) ?? []) this.dirtyTests.add(t);
    this.dirtyNames.clear();
    for (const test of this.dirtyTests) {
      const next = new Set<string>();
      for (const name of this.namesOfTest.get(test) ?? []) for (const e of this.resolve(test, name)) next.add(e.id);
      this.setTargets(test, next);
    }
    this.dirtyTests.clear();
    const out = this.changed;
    this.changed = new Set();
    // ids that no longer exist aren't "changed", they're removed; the caller sees that from the file diff
    for (const id of out) if (!this.byId.has(id)) out.delete(id);
    return out;
  }
}
