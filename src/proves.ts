/**
 * Whether a test a rule names can prove it: does it use the code the rule points to (`at:`)?
 *
 * Read from the text, without running anything, and meant to speak only when it's sure. What a test uses is taken
 * widely: every name it writes, called or not, that's its file's own or imported, every method of a name it writes in
 * the files it loads, and what those write in turn. Only when the rule's code isn't even in there is it said not to use
 * it. A test that drives the app from outside (a browser, an address, a command) can reach anything, so nothing is said
 * about it; nor when a file it loads can't be found. That a test uses the code doesn't say it checks the rule: that
 * takes reading it.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { reachOf, type Reach } from "./depends.ts";
import { git, head } from "./gitlog.ts";
import type { FileFacts } from "./parse.ts";
import { indexRun, type DB } from "./store.ts";
import { bare, bodyOf } from "./testbody.ts";

/** A line that starts a test. */
export const A_TEST = /^\s*(?:it|test)(?:\.\w+)?\s*\(|^\s*(?:async )?def test_|\bfunc test\w*\s*\(|^\s*(?:@Test\b.*)?fun [`\w]/;

// a browser, an address, another program, or a name worked out as it runs: what these reach can't be read here
const OUTSIDE =
  /\b(page|browser|context|cy|app|client|\w*[cC]lient|api|agent|http|https|requests?|server|session|driver|device|element)\s*\.\s*(goto|get|post|put|patch|delete|head|options|request|inject|fetch|visit|launch|open|query|mutate|websocket_connect|handle|dispatch|execute|call|by\w*)\b|\b(fetch|axios|supertest|request|spawn|spawnSync|exec|execSync|execFile|execFileSync|fork|XCUIApplication|TestClient|APIClient|createCaller|createTestClient|getattr|import_module|eval|Worker|run_module|run_path|call_command)\s*\(|\bsubprocess\b|\bimport\(\s*[^"'`\s]/;
const OUTSIDE_TEXT = /\bimport\(\s*(?:[^"'`\s]|`[^`]*\$\{)|\brequire\(\s*[^"'`\s]/;

interface Node {
  path: string;
  start: number;
  end: number;
  name: string;
}
interface Index {
  facts: Map<string, FileFacts>;
  byName: Map<string, Node[]>;
  /** What a file does as it loads: `app.post("/x", save)`, a decorated function. */
  loading: (path: string) => string[];
  names: (n: Node) => string[];
  uses: Map<string, ReturnType<typeof readTest>>; // by test
  text: (path: string) => string | null;
  reach: Reach;
  under: Map<string, Set<string>>; // by the code a rule points to: what that uses
}

const family = (p: string) => (p.endsWith(".py") ? "py" : p.endsWith(".swift") ? "swift" : /\.kts?$/.test(p) ? "kt" : "js");
/** The names some code writes, a member's with its dot: save, .save */
const namesIn = (text: string, path: string): string[] => {
  const code = bare(text, path.endsWith(".py"));
  // `${total(cart)}` and f"{total(cart)}" run code from inside a string
  const inside = [...text.matchAll(/\$?\{([^{}\n]{1,200})\}/g)].map((m) => m[1]).join(" ");
  const out = new Set<string>();
  for (const m of `${code} ; ${inside}`.matchAll(/(\.\s*)?([A-Za-z_$][\w$]*)(\s*:)?/g)) {
    // { total: 3 } names a field; in Python that would be a value
    if (m[3] && !m[1] && !path.endsWith(".py") && /[{,(]\s*$/.test(`${code} ; ${inside}`.slice(Math.max(0, m.index - 20), m.index))) continue;
    out.add(m[1] && !`${code} ; ${inside}`.startsWith("..", m.index - 2) ? `.${m[2]}` : m[2]);
  }
  return [...out];
};
/** Imports only name things. In JavaScript, also `const { build } = await import("./x")`. */
const noImports = (text: string, path: string) =>
  path.endsWith(".py")
    ? text.replace(/^[ \t]*from\s+\S+\s+import\s*(\([^)]*\)|[^\n]*)|^[ \t]*import\s[^\n]*/gm, "")
    : text.replace(/^\s*import\b(?!\s*\()[^;'"]*(?:from\s*)?["'][^"'\n]*["'];?/gm, "").replace(/\b(?:const|let|var)\s+(?:\{[^}]*\}|\w+)\s*=\s*(?:await\s+import|require)\([^)\n]*\)(?:\.\w+)?;?/g, "");

const TOP = /^(?:export\s+)?(?:default\s+)?(?:(?:public|private|internal|open|final|sealed|data|abstract|declare|indirect|fileprivate)\s+)*(?:const|let|var|val|class|enum|struct|object|extension|protocol|interface|actor)\s+(?:class\s+)?([A-Za-z_$][\w$]*)|^([A-Za-z_]\w*)\s*(?::[^=\n]+)?=[^=]/;
/** What stands at the left edge of a file, each with the lines it takes. */
function pieces(text: string): { name: string | null; start: number; end: number }[] {
  const lines = text.split("\n");
  const out: { name: string | null; start: number; end: number }[] = [];
  lines.forEach((l, i) => {
    const more = !l.trim() || /^[\s)\]}]/.test(l);
    if (more && out.length) out.at(-1)!.end = i + 1;
    else if (!more) {
      const m = TOP.exec(l);
      out.push({ name: m ? m[1] ?? m[2] : null, start: i + 1, end: i + 1 });
    }
  });
  return out;
}

let memo: { key: string; index: Index } | null = null;
function indexOf(repo: string, db: DB): Index {
  const key = `${repo}\t${indexRun(db)}`;
  if (memo?.key === key) return memo.index;
  const rows = db.prepare("SELECT path, facts FROM file_cache ORDER BY path").all() as { path: string; facts: string }[];
  const reach = reachOf(repo, db);
  const facts = new Map(rows.map((r) => [r.path, JSON.parse(r.facts) as FileFacts]));
  const texts = new Map<string, string | null>();
  const text = (p: string) => {
    if (!texts.has(p)) {
      try {
        texts.set(p, readFileSync(join(repo, p), "utf8"));
      } catch {
        texts.set(p, null);
      }
    }
    return texts.get(p)!;
  };
  const cut = (path: string, start: number, end: number) => (text(path) ?? "").split("\n").slice(start - 1, end).join("\n");
  const byName = new Map<string, Node[]>();
  const put = (n: Node) => byName.set(n.name, [...(byName.get(n.name) ?? []), n]);
  const loads = new Map<string, { start: number; end: number }[]>();
  const leads = /^@?([A-Za-z_$][\w$]*)\s*\./; // app.post("/x", save), @app.command(): part of what `app` is
  for (const [path, f] of facts) {
    for (const fn of f.functions) put({ path, start: fn.start, end: fn.end, name: fn.short });
    const at = new Set(f.functions.map((fn) => fn.start));
    for (const p of pieces(noImportsKept(text(path) ?? "", path))) {
      // a class that holds tests is all of them: naming it isn't using it
      if (p.name && f.isTest && cut(path, p.start, p.end).split("\n").some((l) => A_TEST.test(l))) continue;
      if (p.name) put({ path, start: p.start, end: p.end, name: p.name });
      else if (leads.test(cut(path, p.start, p.start))) put({ path, start: p.start, end: p.end, name: leads.exec(cut(path, p.start, p.start))![1] });
      else if (!at.has(p.start)) loads.set(path, [...(loads.get(path) ?? []), p]);
    }
  }
  const memoNames = new Map<string, string[]>();
  const names = (n: { path: string; start: number; end: number }) => {
    const k = `${n.path}:${n.start}-${n.end}`;
    if (!memoNames.has(k)) memoNames.set(k, namesIn(cut(n.path, n.start, n.end), n.path));
    return memoNames.get(k)!;
  };
  // a test file's own tests aren't what it does as it loads
  const loading = (path: string) => (facts.get(path)?.isTest ? [] : (loads.get(path) ?? []).filter((p) => !/^\s*(import|from|export\s+(\*|\{|type)|package|"use |'use |#|\/\/|\/\*)/.test(cut(path, p.start, p.start))).flatMap((p) => names({ path, ...p })));
  memo = { key, index: { facts, byName, loading, names, text, uses: new Map(), reach, under: new Map() } };
  return memo.index;
}
/** Imports emptied, with every line kept where it was. */
const noImportsKept = (text: string, path: string) => (path.endsWith(".py") ? text.replace(/^from\s+\S+\s+import\s*\([^)]*\)/gm, (m) => m.replace(/[^\n]/g, "")) : text.replace(/^import\b(?!\s*\()[^;'"]*["'][^"'\n]*["'];?/gm, (m) => m.replace(/[^\n]/g, "")));

/** What a test uses, and what of it the test itself names; null when that can't be told. */
function usedBy(repo: string, db: DB, file: string, line: number): ReturnType<typeof readTest> {
  const uses = indexOf(repo, db).uses;
  const k = `${file}:${line}`;
  if (!uses.has(k)) uses.set(k, readTest(repo, db, file, line));
  return uses.get(k)!;
}
function readTest(repo: string, db: DB, file: string, line: number): { all: Node[]; named: Node[] } | null {
  const ix = indexOf(repo, db);
  const text = ix.text(file);
  const facts = ix.facts.get(file);
  const own = text === null || !facts ? null : bodyOf(text, line, file);
  if (text === null || !facts || own === null) return null;
  // a file of this repo it loads that isn't in the map (built, generated): what's in there can't be read
  for (const s of facts.imports) {
    if (/^\.{1,2}\//.test(s) && !/\.(json|css|scss|svg|png|jpe?g|txt|md|html|ya?ml|sql|snap)$/.test(s) && !/\.py$/.test(file)) {
      const at = posix.join(dirname(file), s);
      if (![...ix.facts.keys()].some((p) => p === at || p.replace(/\.[cm]?[jt]sx?$/, "") === at.replace(/\.[cm]?jsx?$/, "") || p.replace(/\/index\.[cm]?[jt]sx?$/, "") === at) && !existsSync(join(repo, `${at}.json`))) return null;
    }
  }
  // what stands outside every test in its file: beforeEach, a value they share. Its helpers count when they're named
  const lines = text.split("\n");
  const before = (f: { short: string; start: number }) => /^(set_?up|before)/i.test(f.short) || /@Before|autouse\s*=\s*True/.test(lines.slice(Math.max(0, f.start - 3), f.start).join("\n"));
  const taken = [...facts.functions.filter((f) => !before(f)).map((f) => [f.start, f.end]), ...lines.flatMap((l, i) => (A_TEST.test(l) ? [[i + 1, i + (bodyOf(text, i + 1, file) ?? " ").split("\n").length]] : []))];
  const shared = noImports(lines.map((l, i) => (taken.some(([a, b]) => i + 1 >= a && i + 1 <= b) ? "" : l)).join("\n"), file);
  const python = file.endsWith(".py");
  if (OUTSIDE.test(bare(own, python)) || OUTSIDE.test(bare(shared, python)) || OUTSIDE_TEXT.test(own)) return null;

  const loaded = ix.reach([file]);
  // pytest finds these by itself, in this folder and those above
  if (python) for (const p of ix.facts.keys()) if (p.endsWith("conftest.py") && `${file}`.startsWith(p.slice(0, -"conftest.py".length))) for (const q of ix.reach([p])) loaded.add(q);
  const from = [...namesIn(`${own}\n${shared}`, file).map((n) => [n, file]), ...[...loaded].flatMap((p) => ix.loading(p).map((n) => [n, p]))] as [string, string][];
  // a helper of the tests that opens a browser, or calls an address
  const far = (n: Node) => !!ix.facts.get(n.path)?.isTest && OUTSIDE.test(bare((ix.text(n.path) ?? "").split("\n").slice(n.start - 1, n.end).join("\n"), n.path.endsWith(".py")));
  const all = spread(ix, from, loaded, far);
  return all && { all, named: named(ix, namesIn(noImports(own, file), file), file, loaded) };
}

/** What a file means by some names: in the files it loads, or anywhere when none there has it. */
function named(ix: Index, names: string[], from: string, loaded: Set<string>): Node[] {
  const all = (n: string) => (ix.byName.get(n) ?? []).filter((x) => family(x.path) === family(from));
  // Swift and Kotlin see their whole module; so does pytest its fixtures, and what's behind an `import *`
  const wide = !/\.(py|[cm]?[jt]sx?|vue|svelte|html?)$/.test(from) || (from.endsWith(".py") && (!!ix.facts.get(from)?.isTest || /^from\s+\S+\s+import\s+\*/m.test(ix.text(from) ?? "")));
  return names.flatMap((written) => {
    const name = written.replace(/^\./, "");
    if (written !== name) return all(name).filter((n) => loaded.has(n.path));
    const b = ix.facts.get(from)?.bindings?.find((x) => x.name === name);
    const found = [...all(name), ...(b && b.imported !== "*" && b.imported !== name ? all(b.imported) : [])];
    // `import handler from "./save"` can call it anything
    if (b?.imported === "default") for (const p of loaded) {
      const d = ix.facts.get(p)?.defaultExport;
      if (d && p.replace(/(\/index)?\.\w+$/, "").endsWith(b.spec.replace(/^[./@~]+/, "").replace(/\.\w+$/, ""))) found.push({ path: p, start: d.start, end: d.end, name });
    }
    const here = found.filter((n) => loaded.has(n.path));
    if (!b) return wide ? here : here.filter((n) => n.path === from);
    return here.length ? here : found; // imported, and not found where it should be
  });
}
/** Everything some names lead to; null when one of them is `far`. */
function spread(ix: Index, from: [string, string][], loaded: Set<string>, far?: (n: Node) => boolean): Node[] | null {
  const seen = new Map<string, Node>();
  const queue: Node[] = [];
  const follow = (names: string[], path: string) => {
    for (const n of named(ix, names, path, loaded)) {
      const k = `${n.path}:${n.start}-${n.end}`;
      if (!seen.has(k)) queue.push(n);
      seen.set(k, n);
    }
  };
  for (const [n, p] of from) follow([n], p);
  while (queue.length) {
    const n = queue.pop()!;
    if (far?.(n)) return null;
    follow(ix.names(n), n.path);
  }
  return [...seen.values()];
}

const AT = /^(.+):(\d+)(?:-(\d+))?$/;
export interface Place {
  path: string;
  start: number;
  end: number;
}
export const placeOf = (at: string): Place | null => {
  const m = AT.exec(at);
  return m && { path: m[1], start: Number(m[2]), end: Number(m[3] ?? m[2]) };
};

/**
 * The names of the functions a rule points to when a test of its uses none of them. Null when it might, when it
 * can't be told, or when the rule points to nothing that's still there.
 */
export function notUsed(repo: string, db: DB, test: { file: string; line: number }, at: Place[]): string[] | null {
  const ix = indexOf(repo, db);
  const cited = at.flatMap((p) => {
    const fns = (ix.facts.get(p.path)?.functions ?? []).filter((f) => f.start <= p.end && f.end >= p.start);
    // the function it's in, not the ones around that
    const inner = fns.filter((f) => !fns.some((g) => g !== f && g.start >= f.start && g.end <= f.end && g.start <= p.start && g.end >= p.end));
    return inner.map((f) => ({ ...p, name: f.short, from: f.start, to: f.end }));
  });
  if (!cited.length || cited.some((c) => family(c.path) !== family(test.file))) return null;
  const run = usedBy(repo, db, test.file, test.line);
  if (!run?.all.some((n) => !ix.facts.get(n.path)?.isTest)) return null; // it runs nothing that's known: not enough to go on
  const touches = (n: Node, c: { path: string; from: number; to: number }) => n.path === c.path && n.start <= c.to && n.end >= c.from;
  if (cited.some((c) => run.all.some((n) => touches(n, c)))) return null;
  // the rule is where a lesson ends, and the test is of what that calls to plan the first review: part of the rule
  const key = cited.map((c) => `${c.path}:${c.from}`).join();
  const below = ix.under.get(key) ?? new Set(spread(ix, cited.flatMap((c) => ix.names({ path: c.path, start: c.from, end: c.to, name: c.name }).map((n): [string, string] => [n, c.path])), ix.reach(cited.map((c) => c.path)))!.map((n) => `${n.path}:${n.start}`));
  ix.under.set(key, below);
  if (run.named.some((n) => !ix.facts.get(n.path)?.isTest && below.has(`${n.path}:${n.start}`))) return null;
  return [...new Set(cited.map((c) => c.name))];
}

/**
 * Where a requirement's cited lines are now. They were written down as the code was then, and code moves: each is taken
 * from the commit its line of the file dates from and carried through what changed since. One whose own lines are gone
 * is left out.
 */
export function placesNow(repo: string, reqPath: string, ats: string[]): Place[] {
  const dates = blamed(repo, reqPath);
  return ats.flatMap((at) => {
    const p = placeOf(at);
    if (!p) return [];
    const sha = dates.find((d) => /^\s*-\s*at:/.test(d.text) && d.text.includes(at))?.sha;
    if (!sha) return [p]; // just written, about the code as it is
    let by = 0;
    for (const h of hunks(repo, sha, p.path)) {
      const last = h.from + Math.max(h.took, 1) - 1;
      if (h.took ? last < p.start : h.from < p.start) by += h.gave - h.took;
      else if (h.took && h.from <= p.start && last >= p.end) return [];
      else if (h.from <= p.end) p.end += h.gave - h.took;
    }
    return [{ path: p.path, start: p.start + by, end: Math.max(p.start, p.end) + by }];
  });
}
const blames = new Map<string, { text: string; sha: string | null }[]>();
function blamed(repo: string, path: string): { text: string; sha: string | null }[] {
  let now = "";
  try {
    now = readFileSync(join(repo, path), "utf8");
  } catch {
    return [];
  }
  const key = `${repo}\t${head(repo)}\t${path}\t${now}`;
  if (!blames.has(key)) {
    if (blames.size > 500) blames.clear();
    const out: { text: string; sha: string | null }[] = [];
    let sha = "";
    for (const l of git(repo, ["blame", "--porcelain", "--", path], false).split("\n")) {
      if (/^[0-9a-f]{40} \d/.test(l)) sha = l.slice(0, 40);
      else if (l.startsWith("\t")) out.push({ text: l.slice(1), sha: /^0+$/.test(sha) ? null : sha });
    }
    blames.set(key, out);
  }
  return blames.get(key)!;
}
interface Hunk {
  from: number;
  took: number;
  gave: number;
}
const diffs = new Map<string, Hunk[]>();
function hunks(repo: string, sha: string, path: string): Hunk[] {
  let now = "";
  try {
    now = readFileSync(join(repo, path), "utf8");
  } catch {
    return [{ from: 1, took: 1e9, gave: 0 }];
  }
  const key = `${repo}\t${sha}\t${path}\t${now}`;
  if (!diffs.has(key)) {
    if (diffs.size > 500) diffs.clear();
    const d = git(repo, ["diff", "-U0", "--no-color", "--no-ext-diff", "--no-renames", sha, "--", path], false);
    diffs.set(key, [...d.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)].map((m) => ({ from: Number(m[1]), took: Number(m[2] ?? 1), gave: Number(m[3] ?? 1) })));
  }
  return diffs.get(key)!;
}
