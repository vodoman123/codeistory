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

const STRIP_EXT = [".d.ts", ".tsx", ".ts", ".jsx", ".js", ".mjs", ".cjs", ".py", ".swift", ".kts", ".kt"];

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
const NODE_BUILTINS = new Set(["assert", "buffer", "child_process", "cluster", "crypto", "dgram", "dns", "events", "fs", "http", "http2", "https", "module", "net", "os", "path", "perf_hooks", "process", "querystring", "readline", "stream", "string_decoder", "timers", "tls", "tty", "url", "util", "v8", "vm", "worker_threads", "zlib"]);

export function importCandidates(importer: string, spec: string, aliases?: Map<string, string>): string[] {
  const base = posix.dirname(importer);
  const cands: string[] = [];
  // Workspace packages first (#29): "@acme/ui" and "@acme/ui/button" map to their source in the repo.
  if (aliases?.size && !spec.startsWith(".")) {
    const exact = aliases.get(spec);
    if (exact !== undefined) return [exact];
    let best = "";
    for (const name of aliases.keys()) if (spec.startsWith(name + "/") && name.length > best.length && !name.includes("/", name.startsWith("@") ? name.indexOf("/") + 1 : 0)) best = name;
    if (best) return [moduleKey(`${aliases.get(best)}/${spec.slice(best.length + 1)}`)];
  }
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
export function resolveImports(importer: string, specs: string[], keys: Set<string>, aliases?: Map<string, string>): Set<string> {
  const set = new ModuleSet();
  for (const k of keys) set.add(k);
  const found = new Set<string>();
  for (const spec of specs) for (const c of importCandidates(importer, spec, aliases)) for (const k of set.match(c)) found.add(k);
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
  /** Workspace package names → source module keys (apps.ts). Empty outside monorepos. */
  private aliases: Map<string, string>;
  constructor(aliases: Map<string, string> = new Map()) {
    this.aliases = aliases;
  }

  private files = new Map<string, FileFacts>();
  private ids = new Map<string, string[]>(); // path → ids aligned with facts.functions
  private byId = new Map<string, Entry>();
  private byShort = new Map<string, Entry[]>(); // source files only
  private modules = new ModuleSet();
  private importsOf = new Map<string, Set<string>>(); // path → module keys it imports
  private reexportsOf = new Map<string, Set<string>>(); // barrel path → module keys it re-exports
  private pathsOfKey = new Map<string, Set<string>>(); // module key → files with that key
  private reachCache = new Map<string, Set<string>>(); // path → keys it imports, through barrels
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
    add(this.pathsOfKey, moduleKey(path), path);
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
    this.reachCache.delete(path);
    if (this.reexportsOf.get(path)?.size) this.barrelChanged(moduleKey(path));
    this.reexportsOf.delete(path);
    this.pathsOfKey.get(moduleKey(path))?.delete(path);
    this.files.delete(path);
    this.ids.delete(path);
  }

  /** A barrel's re-exports changed: anything that reached modules through it must re-resolve. */
  private barrelChanged(key: string) {
    for (const [p, keys] of this.reachCache) if (keys.has(key) && this.files.get(p)?.isTest) this.dirtyTests.add(p);
    this.reachCache.clear();
  }

  /**
   * A specifier that can't be code in this repo: a Node built-in (`node:path`, `fs`). Other packages aren't
   * judged: workspace detection can miss a package (a wildcard `exports` map), and then the old fallbacks,
   * which found it by name, are right more often than not.
   */
  private outside(spec: string): boolean {
    if (spec.startsWith("node:")) return true;
    return NODE_BUILTINS.has(spec.split("/")[0]);
  }

  /** Keys a module re-exports, transitively: what importing it can bring in. */
  private reachOfKey(key: string): Set<string> {
    const out = new Set<string>([key]);
    const queue = [key];
    while (queue.length) {
      const k = queue.pop()!;
      for (const p of this.pathsOfKey.get(k) ?? []) {
        for (const r of this.reexportsOf.get(p) ?? []) {
          if (out.has(r)) continue;
          out.add(r);
          queue.push(r);
        }
      }
    }
    return out;
  }

  /** Keys a file imports, following barrels (`export * from`, a package's __init__) transitively. */
  private reach(path: string): Set<string> {
    const hit = this.reachCache.get(path);
    if (hit) return hit;
    const out = new Set(this.importsOf.get(path) ?? []);
    const queue = [...out];
    while (queue.length) {
      const k = queue.pop()!;
      for (const p of this.pathsOfKey.get(k) ?? []) {
        for (const r of this.reexportsOf.get(p) ?? []) {
          if (out.has(r)) continue;
          out.add(r);
          queue.push(r);
        }
      }
    }
    this.reachCache.set(path, out);
    return out;
  }

  private computeImports(path: string) {
    const ff = this.files.get(path)!;
    const found = new Set<string>();
    const segs = new Set<string>();
    for (const spec of ff.imports) {
      for (const c of importCandidates(path, spec, this.aliases)) {
        segs.add(lastSegment(c));
        for (const k of this.modules.match(c)) found.add(k);
      }
    }
    for (const seg of this.importSegs.get(path) ?? []) this.importersBySeg.get(seg)?.delete(path);
    for (const seg of segs) add(this.importersBySeg, seg, path);
    this.importSegs.set(path, segs);
    const before = this.importsOf.get(path);
    this.importsOf.set(path, found);
    this.reachCache.delete(path);
    const same = before && before.size === found.size && [...found].every((k) => before.has(k));
    if (!same && ff.isTest) this.dirtyTests.add(path);

    const re = new Set<string>();
    for (const spec of ff.reexports ?? []) {
      for (const c of importCandidates(path, spec, this.aliases)) for (const k of this.modules.match(c)) if (k !== moduleKey(path)) re.add(k);
    }
    const prev = this.reexportsOf.get(path);
    const sameRe = prev ? prev.size === re.size && [...re].every((k) => prev.has(k)) : re.size === 0;
    this.reexportsOf.set(path, re);
    if (!sameRe) this.barrelChanged(moduleKey(path));
  }

  /** A module appeared or vanished: files whose imports could name it re-resolve them. */
  private moduleChanged(key: string) {
    this.reachCache.clear(); // a new or vanished module can change what barrels reach
    // Copy first: computeImports removes and re-adds p in this same set, and a live Set iterator
    // visits re-added entries, which loops forever.
    for (const p of [...(this.importersBySeg.get(lastSegment(key)) ?? [])]) if (this.files.has(p)) this.computeImports(p);
  }

  /** The module key an import specifier in `path` resolves to, if it resolves in the repo. */
  importKeyOf(path: string, spec: string): string | undefined {
    for (const c of importCandidates(path, spec, this.aliases)) {
      const m = this.modules.match(c);
      if (m.length === 1) return m[0];
    }
    return undefined;
  }

  /**
   * A Swift call through a shared Kotlin framework's type (kmp:Framework.Type.method): the Kotlin function
   * Type.method, when exactly one matches (overloads of it in one file count as one). Otherwise unlinked.
   */
  resolveBridged(spec: string): Entry[] {
    const m = /^kmp:([^.]+)\.(\w+)\.(\w+)$/.exec(spec);
    if (!m) return [];
    const [, , type, method] = m;
    const cands = (this.byShort.get(method) ?? []).filter((c) => /\.kts?$/.test(c.path) && !c.fn.nested && new RegExp(`(^|\\.)${type}\\.${method}(@\\d+)?$`).test(c.fn.name));
    return cands.length && cands.every((c) => c.path === cands[0].path && c.fn.name.replace(/@\d+$/, "") === cands[0].fn.name.replace(/@\d+$/, "")) ? cands : [];
  }

  resolve(callerPath: string, name: string): Entry[] {
    if (name.startsWith("kmp:")) return this.resolveBridged(name);
    // a Python call never runs a TypeScript function (a model class User() isn't the frontend's <User>); nor
    // does Swift run Kotlin, or the reverse
    const family = (p: string) => (p.endsWith(".py") ? "py" : p.endsWith(".swift") ? "swift" : /\.kts?$/.test(p) ? "kt" : "js");
    let cands = this.byShort.get(name)?.filter((c) => family(c.path) === family(callerPath));
    if (!cands?.length) return [];
    const same = cands.filter((c) => c.path === callerPath);
    if (same.length) return same;
    // The file's own import says where the name comes from: `import { build } from "./indexer"`, or a lazy
    // `const { build } = await import("./indexer")`. A name from an outside package (`resolve` from node:path)
    // is never a function in this repo, however unique its name is here.
    const binding = this.files.get(callerPath)?.bindings?.find((b) => b.name === name && b.imported !== "*");
    if (binding) {
      const key = this.importKeyOf(callerPath, binding.spec);
      if (!key && this.outside(binding.spec)) return []; // a Node built-in or a package that isn't in this repo
      const want = binding.imported === "default" ? name : binding.imported;
      const from = !key ? [] : (this.byShort.get(want) ?? []).filter((c) => !c.fn.nested && moduleKey(c.path) === key);
      if (from.length) return from;
      // re-exported through a barrel: anything the imported module reaches
      const via = !key ? [] : (this.byShort.get(want) ?? []).filter((c) => !c.fn.nested && this.reachOfKey(key).has(moduleKey(c.path)));
      if (new Set(via.map((c) => moduleKey(c.path))).size === 1) return via;
      // imported from a module here that has no function by that name: a class or a constant, not some other
      // function that happens to share the name
      if (key) return [];
    }
    cands = cands.filter((c) => !c.fn.nested && !c.fn.own); // d.prepare() isn't another module's private prepare()
    const imports = this.reach(callerPath);
    const imported = cands.filter((c) => imports.has(moduleKey(c.path)));
    if (imported.length) {
      // Several reachable modules define the name (a barrel re-exporting dozens of locales, each with its
      // own error()): that's a guess, so leave it unlinked. Repeats within one module are fine.
      return new Set(imported.map((c) => moduleKey(c.path))).size === 1 ? imported : [];
    }
    // one candidate, or overloads of one name in one file (Swift and Kotlin overload by parameters)
    return cands.length === 1 || cands.every((c) => c.path === cands[0].path && c.fn.name.replace(/@\d+$/, "") === cands[0].fn.name.replace(/@\d+$/, "")) ? cands : [];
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

/** What each file imports, as files: every match when a name could mean several, so nothing it uses is left out. */
export function importGraph(files: { path: string; imports: string[]; reexports: string[] }[], aliases?: Map<string, string>): Map<string, Set<string>> {
  const modules = new ModuleSet();
  const byKey = new Map<string, string[]>();
  for (const f of files) {
    const k = moduleKey(f.path);
    modules.add(k);
    byKey.set(k, [...(byKey.get(k) ?? []), f.path]);
  }
  return new Map(files.map((f) => [f.path, new Set([...f.imports, ...f.reexports].flatMap((s) => importCandidates(f.path, s, aliases)).flatMap((c) => modules.match(c)).flatMap((k) => byKey.get(k) ?? []).filter((p) => p !== f.path))]));
}
