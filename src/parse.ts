/**
 * Extract functions, their calls and their docs from source files with tree-sitter (WASM build).
 *
 * This is the exact layer: syntax only, no types and no meaning. Everything here is a fact that comes out
 * the same on every run. Which function a call actually reaches is decided later, approximately, in
 * links.ts. What a function is for is out of reach for code altogether (see docs/DESIGN.md).
 */

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Language, Parser, type Node } from "web-tree-sitter";
import { nativeEntries, nativeWalk } from "./parse-native.ts";

const require = createRequire(import.meta.url);

/**
 * Bumped whenever what parseFile returns changes (a new language, entry kind or field), so an upgrade re-parses
 * instead of serving facts cached by the old version.
 */
export const FACTS_VERSION = "10";

export type Lang = "python" | "typescript" | "tsx" | "swift" | "kotlin";

const isNative = (lang: Lang): lang is "swift" | "kotlin" => lang === "swift" || lang === "kotlin";

const EXT_TO_LANG: [string, Lang][] = [
  [".py", "python"],
  [".ts", "typescript"],
  [".mts", "typescript"],
  [".cts", "typescript"],
  [".tsx", "tsx"],
  [".js", "tsx"], // the TSX grammar parses plain JS and JSX
  [".jsx", "tsx"],
  [".mjs", "tsx"],
  [".cjs", "tsx"],
  [".swift", "swift"],
  [".kt", "kotlin"],
  [".kts", "kotlin"],
  [".html", "tsx"], // its inline <script> blocks, read as JavaScript (htmlScripts)
  [".htm", "tsx"],
];

const SCRIPT_TYPES = /^(|text\/javascript|application\/javascript|module|text\/jsx|text\/babel)$/i;

/**
 * An HTML file's inline scripts as JavaScript, everything else blanked to spaces (newlines kept), so every
 * function keeps its line in the HTML file. Script types that aren't JavaScript are listed in `skipped`.
 */
export function htmlScripts(source: string): { js: string; skipped: string[] } {
  const out = source.replace(/[^\n]/g, " ").split("");
  const skipped: string[] = [];
  for (const m of source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1];
    if (/\bsrc\s*=/.test(attrs)) continue; // loads a file: that file is indexed on its own
    const type = (/\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1] ?? "").trim();
    if (!SCRIPT_TYPES.test(type)) {
      if (!/json|importmap|speculationrules/i.test(type)) skipped.push(`<script type="${type}">`);
      continue;
    }
    const start = m.index! + m[0].indexOf(">") + 1;
    for (let i = 0; i < m[2].length; i++) out[start + i] = m[2][i];
  }
  return { js: out.join(""), skipped };
}


const TEST_PATH = new RegExp(
  String.raw`(^|/)(__tests__|__mocks__|tests?|e2e)/|\.(test|spec)\.[a-z]+$|(^|/)test_[^/]*\.py$|_test\.py$` +
    String.raw`|(^|/)(test-?helpers?|test-?utils|setup-?tests|jest\.setup|conftest)\.[a-z]+$`,
  "i",
);
// Xcode and Gradle name test folders and files with a capital T: AppTests/, AppUITests/, src/jvmTest/,
// RoomTests.swift, ShopTest.kt. Case matters here, or "latest/" would count.
const NATIVE_TEST_PATH = /(^|\/)\w*Tests?\/|(^|\/)\w+Tests?\.(swift|kt)$/;

export interface Fn {
  name: string; // qualified: Class.method or outer.inner
  short: string; // bare name, used to resolve calls
  kind: "function" | "method" | "component";
  start: number; // 1-based, inclusive
  end: number;
  signature: string;
  bodyHash: string; // whole definition, so a rename or signature change counts as a change
  implHash: string; // body only, so a rename with the same body can be recognised as the same function
  hasDoc: boolean;
  docLines?: [number, number]; // where the doc comment or docstring sits, for staleness (#17)
  exported: boolean;
  nested: boolean; // defined inside another function: not reachable from other files
  calls: string[];
}

export interface FileFacts {
  path: string;
  lang: Lang;
  isTest: boolean;
  functions: Fn[];
  fileCalls: string[]; // calls outside any named function (test bodies, module setup)
  imports: string[]; // import specifiers, used to break ties when resolving names
  reexports: string[]; // `export … from` specifiers (and a Python __init__'s imports): barrels pass these through
  entries: EntryFact[]; // where execution can start in this file (#31)
  bindings: Binding[]; // local names imports introduce, so a flow knows what `db` in db.query() is (#32)
  defaultExport?: { name?: string; start: number; end: number; fetch?: boolean }; // file-route frameworks use it
  pageRefs?: string[]; // HTML files it names by file name ("phone.html")
  guards?: [number, number, string[]][]; // Swift: lines inside #if os(…) blocks and the platforms they build for
  skippedScripts?: string[]; // in an HTML file: script blocks of types it doesn't read (<script type="text/x-template">)
}

/** A local name an import introduces: `import { supabase as db } from './lib'` → { name: "db", spec: "./lib", imported: "supabase" }. */
export interface Binding {
  name: string;
  spec: string;
  imported: string; // the exported name, "default", or "*" for a namespace
}

/** `const { build } = await import("./indexer.ts")` anywhere in the file: lazy imports bind names too. */
function lazyBindings(root: Node): Binding[] {
  const out: Binding[] = [];
  for (const d of root.descendantsOfType("variable_declarator")) {
    if (!d) continue;
    let v = field(d, "value");
    if (v?.type === "await_expression") v = namedKids(v)[0] ?? null;
    if (v?.type !== "call_expression" || field(v, "function")?.type !== "import") continue;
    const spec = (namedKids(field(v, "arguments") ?? v)[0]?.text ?? "").replace(/^['"`]|['"`]$/g, "");
    if (!spec) continue;
    const id = field(d, "name");
    if (id?.type === "identifier") out.push({ name: id.text, spec, imported: "*" });
    else if (id?.type === "object_pattern") {
      for (const p of namedKids(id)) {
        if (p.type === "shorthand_property_identifier_pattern") out.push({ name: p.text, spec, imported: p.text });
        else if (p.type === "pair_pattern") out.push({ name: text(field(p, "value")), spec, imported: text(field(p, "key")) });
      }
    }
  }
  return out;
}

function importBindings(root: Node, lang: Lang): Binding[] {
  const out: Binding[] = lang === "python" ? [] : lazyBindings(root);
  for (const n of namedKids(root)) {
    if (lang !== "python") {
      if (n.type === "import_statement") {
        const spec = text(field(n, "source")).replace(/^['"]|['"]$/g, "");
        const clause = namedKids(n).find((c) => c.type === "import_clause");
        for (const c of clause ? namedKids(clause) : []) {
          if (c.type === "identifier") out.push({ name: c.text, spec, imported: "default" });
          else if (c.type === "namespace_import") {
            const id = namedKids(c).find((x) => x.type === "identifier");
            if (id) out.push({ name: id.text, spec, imported: "*" });
          } else if (c.type === "named_imports") {
            for (const sp of namedKids(c).filter((x) => x.type === "import_specifier")) {
              const name = text(field(sp, "name"));
              out.push({ name: text(field(sp, "alias")) || name, spec, imported: name });
            }
          }
        }
      } else if (n.type === "lexical_declaration" || n.type === "variable_declaration") {
        // const x = require('y') · const { a } = require('y')
        for (const d of namedKids(n).filter((x) => x.type === "variable_declarator")) {
          const v = field(d, "value");
          if (v?.type !== "call_expression" || text(field(v, "function")) !== "require") continue;
          const spec = (namedKids(field(v, "arguments") ?? v)[0]?.text ?? "").replace(/^['"`]|['"`]$/g, "");
          const id = field(d, "name");
          if (id?.type === "identifier") out.push({ name: id.text, spec, imported: "default" });
          else if (id?.type === "object_pattern") for (const p of namedKids(id)) out.push({ name: p.text.split(":").at(-1)!.trim(), spec, imported: p.text.split(":")[0].trim() });
        }
      }
    } else if (n.type === "import_statement") {
      for (const c of namedKids(n)) {
        if (c.type === "dotted_name") out.push({ name: c.text.split(".")[0], spec: c.text, imported: "*" });
        else if (c.type === "aliased_import") out.push({ name: text(field(c, "alias")), spec: text(field(c, "name")), imported: "*" });
      }
    } else if (n.type === "import_from_statement") {
      const spec = text(field(n, "module_name"));
      for (const c of namedKids(n).filter((x) => x !== field(n, "module_name"))) {
        if (c.type === "dotted_name") out.push({ name: c.text, spec, imported: c.text });
        else if (c.type === "aliased_import") out.push({ name: text(field(c, "alias")), spec, imported: text(field(c, "name")) });
      }
    }
  }
  return out;
}

/** An entry point seen in the syntax: a route registration, a serve() call, a __main__ block, a CLI command. */
export interface EntryFact {
  kind: "route" | "screen" | "handler" | "cli" | "job" | "tool" | "procedure";
  label: string; // "GET /users/:id", "serve", "cli main"
  line: number;
  target?: string; // a function name to resolve, when the handler is named
  span?: [number, number]; // the handler's lines, when it's written inline
  block?: boolean; // the span is a block of statements (a command's `case`), not a function
  present?: string; // a SwiftUI view or Compose screen presented here (a switch case, a sheet, a nav route), by type name
  route?: string; // the navigation route it's presented under, when it has one: composable("settings") { … }
}

// `switch (cmd)` with string cases is a command dispatcher: each case is a subcommand.
const COMMAND_SUBJECT = /^(cmd|command|subcommand|sub|verb|action|op|mode|task|argv\[[0-2]\]|args\[0\]|positionals\[0\]|rest\[0\]|process\.argv\[2\]|sys\.argv\[1\])$/i;

const ROUTE_METHODS = new Set(["get", "post", "put", "patch", "delete", "del", "all", "options", "head", "use", "route"]);
const isPathLiteral = (n: Node | undefined) =>
  !!n && (n.type === "string" || n.type === "template_string") && /^['"`]\/|^['"`]\*/.test(n.text);
const unquote = (s: string) => s.replace(/^['"`]|['"`]$/g, "");
const FN_TYPES = new Set(["arrow_function", "function_expression", "function", "lambda"]);

function handlerOf(n: Node | undefined): Pick<EntryFact, "target" | "span"> {
  if (!n) return {};
  if (FN_TYPES.has(n.type)) return { span: [n.startPosition.row + 1, n.endPosition.row + 1] };
  if (n.type === "identifier") return { target: n.text };
  if (n.type === "member_expression") return { target: text(field(n, "property")) || undefined };
  if (n.type === "call_expression") {
    // wrap(handler) → the handler; createMiddleware({...}) → the factory, whose flow is how the handler works
    const last = namedKids(field(n, "arguments") ?? n).at(-1);
    if (last && (FN_TYPES.has(last.type) || last.type === "identifier" || last.type === "call_expression")) return handlerOf(last);
    const fn = field(n, "function");
    if (fn?.type === "identifier") return { target: fn.text };
    if (fn?.type === "member_expression") return { target: text(field(fn, "property")) || undefined };
  }
  return {};
}

/** Entry points and the default export, from one pass over the tree. */
function findEntries(root: Node, lang: Lang): { entries: EntryFact[]; defaultExport?: FileFacts["defaultExport"] } {
  const entries: EntryFact[] = [];
  let defaultExport: FileFacts["defaultExport"];
  const stack: Node[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    const t = n.type;
    if (lang !== "python") {
      if (t === "call_expression") {
        const fn = field(n, "function");
        const args = namedKids(field(n, "arguments") ?? n);
        // TanStack Router file routes: createFileRoute("/_layout/items")({ component: Items }). Pathless layout
        // segments (_layout) aren't in the URL; a route whose last segment is one is a layout, not a screen.
        if (fn?.type === "call_expression" && /^create(Lazy)?FileRoute$/.test(text(field(fn, "function")))) {
          const routeArg = namedKids(field(fn, "arguments") ?? fn)[0];
          const route = routeArg && /string/.test(routeArg.type) ? unquote(routeArg.text) : null;
          const segs = route?.split("/") ?? [];
          const last = segs.at(-1) ?? "";
          if (route !== null && !(last.startsWith("_") || last.startsWith("__"))) {
            const url = "/" + segs.filter((x) => x && !x.startsWith("_") && x !== "index").map((x) => (x.startsWith("$") ? (x === "$" ? "*" : ":" + x.slice(1)) : x)).join("/");
            const opts = args.find((a) => a.type === "object");
            const comp = opts ? namedKids(opts).find((p) => p.type === "pair" && text(field(p, "key")) === "component") : undefined;
            const value = comp ? field(comp, "value") : undefined;
            entries.push({ kind: "screen", label: `screen ${url}`, line: n.startPosition.row + 1, ...(value?.type === "identifier" ? { target: value.text } : value ? { span: [value.startPosition.row + 1, value.endPosition.row + 1] as [number, number] } : {}) });
          }
        }
        // app.get('/x', handler) · router.post('/x', mw, handler) · app.on('GET', '/x', handler)
        if (fn?.type === "member_expression") {
          const method = text(field(fn, "property"));
          // page.route("**/*", …) is Playwright or Puppeteer intercepting requests in a test or script, not a server route
          const intercept = /^(page|context|browserContext|ctx|frame|browser|p)$/i.test(text(field(fn, "object"))) || /^['"`]\*\*/.test(args[0]?.text ?? "");
          if (ROUTE_METHODS.has(method) && args.length >= 2 && isPathLiteral(args[0]) && !intercept) {
            entries.push({ kind: "route", label: `${method === "del" ? "DELETE" : method.toUpperCase()} ${unquote(args[0].text)}`, line: n.startPosition.row + 1, ...handlerOf(args.at(-1)) });
          } else if (method === "on" && args.length >= 3 && args[0].type === "string" && isPathLiteral(args[1])) {
            entries.push({ kind: "route", label: `${unquote(args[0].text).toUpperCase()} ${unquote(args[1].text)}`, line: n.startPosition.row + 1, ...handlerOf(args.at(-1)) });
          } else if (method === "serve" && /^(Deno|Bun)$/.test(text(field(fn, "object")))) {
            entries.push({ kind: "handler", label: `${text(field(fn, "object"))}.serve`, line: n.startPosition.row + 1, ...handlerOf(args.at(-1)) });
          } else if (method === "schedule" && args.length >= 2 && args[0].type === "string") {
            entries.push({ kind: "job", label: `cron ${unquote(args[0].text)}`, line: n.startPosition.row + 1, ...handlerOf(args.at(-1)) });
          }
          else if (/^(query|mutation|subscription)$/.test(method) && args.length >= 1 && /[Pp]rocedure\b/.test(text(field(fn, "object")))) {
            // tRPC: export const getUserRoute = authenticatedProcedure.input(...).mutation(async ({ input }) => …),
            // or `getUser: publicProcedure.query(…)` inside a router
            let up: Node | null = n.parent;
            while (up && up.type !== "variable_declarator" && up.type !== "pair" && up.type !== "program") up = up.parent;
            const raw = up && up.type !== "program" ? text(field(up, up.type === "pair" ? "key" : "name")).replace(/^['"]|['"]$/g, "") : "";
            const name = raw.replace(/(Route|Procedure|Handler)$/, "") || "procedure";
            entries.push({ kind: "procedure", label: `${method} ${name}`, line: n.startPosition.row + 1, ...handlerOf(args.at(-1)) });
          }
          else if (/^(registerTool|tool|addTool)$/.test(method) && args.length >= 2 && args[0].type === "string" && /^\w[\w-]*$/.test(unquote(args[0].text))) {
            // MCP servers: server.registerTool("name", {...}, handler) / server.tool("name", ..., handler)
            entries.push({ kind: "tool", label: `tool ${unquote(args[0].text)}`, line: n.startPosition.row + 1, ...handlerOf(args.at(-1)) });
          }
        } else if (fn?.type === "identifier" && fn.text === "serve" && args.length) {
          entries.push({ kind: "handler", label: "serve", line: n.startPosition.row + 1, ...handlerOf(args.at(-1)) });
        }
      } else if (t === "switch_statement") {
        const subject = text(field(n, "value")).replace(/^\((.*)\)$/s, "$1").trim();
        const cases = namedKids(field(n, "body") ?? n).filter((c) => c.type === "switch_case" && field(c, "value")?.type === "string");
        if (COMMAND_SUBJECT.test(subject) && cases.length >= 3) {
          for (const c of cases) {
            const name = unquote(field(c, "value")!.text);
            if (!/^[\w:-]+$/.test(name)) continue;
            entries.push({ kind: "cli", label: `command ${name}`, line: c.startPosition.row + 1, span: [c.startPosition.row + 1, c.endPosition.row + 1], block: true });
          }
        }
      } else if (t === "export_statement" && !n.children.some((c) => c?.type === "default")) {
        // export const handler = lambdaHandler({...}) (AWS Lambda): the handler is what a call returns
        for (const decl of namedKids(n).filter((c) => c.type === "lexical_declaration" || c.type === "variable_declaration")) {
          for (const d of namedKids(decl).filter((x) => x.type === "variable_declarator")) {
            const value = field(d, "value");
            if (text(field(d, "name")) === "handler" && value?.type === "call_expression") {
              entries.push({ kind: "handler", label: "handler", line: d.startPosition.row + 1, ...handlerOf(value) });
            }
          }
        }
      } else if (t === "export_statement" && n.children.some((c) => c?.type === "default")) {
        const d = namedKids(n).find((c) => c.type !== "comment" && c.type !== "decorator");
        if (d) {
          const name = d.type === "identifier" ? d.text : text(field(d, "name")) || undefined;
          const fetch = d.type === "object" && namedKids(d).some((p) => (p.type === "method_definition" || p.type === "pair") && text(field(p, p.type === "pair" ? "key" : "name")) === "fetch");
          defaultExport = { name, start: d.startPosition.row + 1, end: d.endPosition.row + 1, fetch };
        }
      }
    } else {
      if (t === "decorated_definition") {
        const def = field(n, "definition");
        const name = text(field(def, "name"));
        for (const dec of namedKids(n).filter((c) => c.type === "decorator")) {
          const call = namedKids(dec)[0];
          const fn = call?.type === "call" ? field(call, "function") : call;
          const method = fn?.type === "attribute" ? text(field(fn, "attribute")) : fn?.text ?? "";
          const args = call?.type === "call" ? namedKids(field(call, "arguments") ?? call) : [];
          const path = args.find((a) => a.type === "string");
          if (["get", "post", "put", "patch", "delete", "head", "options", "websocket", "api_route", "route"].includes(method) && path && /^['"]\//.test(path.text.replace(/^[rbuf]+/i, ""))) {
            let verb = method === "route" || method === "api_route" ? "ANY" : method.toUpperCase();
            const methods = args.find((a) => a.type === "keyword_argument" && /^methods\s*=/.test(a.text));
            if (methods) verb = (methods.text.match(/['"](\w+)['"]/g) ?? []).map((m) => unquote(m).toUpperCase()).join("|") || verb;
            entries.push({ kind: "route", label: `${verb} ${unquote(path.text.replace(/^[rbuf]+/i, ""))}`, line: n.startPosition.row + 1, target: name });
          } else if (method === "command" || method === "group") {
            entries.push({ kind: "cli", label: `cli ${name}`, line: n.startPosition.row + 1, target: name });
          } else if (method === "tool" && /mcp|server/i.test(fn?.type === "attribute" ? text(field(fn, "object")) : "")) {
            entries.push({ kind: "tool", label: `tool ${name}`, line: n.startPosition.row + 1, target: name });
          } else if (["task", "shared_task", "periodic_task", "job"].includes(method)) {
            entries.push({ kind: "job", label: `job ${name}`, line: n.startPosition.row + 1, target: name });
          }
        }
      } else if (t === "class_definition") {
        // Graphene (GraphQL): a mutation class runs perform_mutation / mutate; a Query(ies) ObjectType resolves
        // fields with resolve_<field>. Labelled by their GraphQL names: CheckoutComplete → checkoutComplete.
        const cls = text(field(n, "name"));
        const bases = text(field(n, "superclasses"));
        const members = namedKids(field(n, "body") ?? n).map((m) => ({ node: m, def: m.type === "decorated_definition" ? field(m, "definition") : m })).filter((m) => m.def?.type === "function_definition");
        const span = (m: { node: Node }) => [m.node.startPosition.row + 1, m.node.endPosition.row + 1] as [number, number];
        // an abstract base (`class Meta: abstract = True`) isn't in the schema; its subclasses are
        const abstract = /class\s+Meta\b[^]*?\babstract\s*=\s*True/.test(text(field(n, "body") ?? n));
        if (/Mutation\b/.test(bases) && !abstract) {
          const run = members.find((m) => /^(perform_mutation|mutate|mutate_and_get_payload)$/.test(text(field(m.def!, "name"))));
          if (run) entries.push({ kind: "procedure", label: `mutation ${cls.charAt(0).toLowerCase()}${cls.slice(1)}`, line: n.startPosition.row + 1, target: `${cls}.${text(field(run.def!, "name"))}`, span: span(run) });
        } else if (/ObjectType\b/.test(bases) && /Quer(y|ies)$/.test(cls)) {
          for (const m of members) {
            const fn = text(field(m.def!, "name"));
            if (!fn.startsWith("resolve_")) continue;
            const gql = fn.slice(8).replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
            entries.push({ kind: "procedure", label: `query ${gql}`, line: m.node.startPosition.row + 1, target: `${cls}.${fn}`, span: span(m) });
          }
        }
      } else if (t === "match_statement" && COMMAND_SUBJECT.test(text(field(n, "subject")).trim())) {
        const cases = namedKids(field(n, "body") ?? n).filter((c) => c.type === "case_clause");
        const named = cases.map((c) => ({ c, s: /^['"]([\w:-]+)['"]$/.exec(text(namedKids(c).find((k) => k.type === "case_pattern") ?? null).trim()) })).filter((x) => x.s);
        if (named.length >= 3) for (const { c, s } of named) entries.push({ kind: "cli", label: `command ${s![1]}`, line: c.startPosition.row + 1, span: [c.startPosition.row + 1, c.endPosition.row + 1], block: true });
      } else if (t === "if_statement" && /^__name__\s*==\s*['"]__main__['"]$/.test(text(field(n, "condition")).trim())) {
        const body = field(n, "consequence");
        const firstCall = body ? (() => {
          const q: Node[] = [body];
          while (q.length) {
            const x = q.shift()!;
            if (x.type === "call") {
              const f = field(x, "function");
              return f?.type === "identifier" ? f.text : text(field(f, "attribute")) || undefined;
            }
            q.push(...namedKids(x));
          }
          return undefined;
        })() : undefined;
        entries.push({ kind: "cli", label: "__main__", line: n.startPosition.row + 1, target: firstCall, span: body ? [body.startPosition.row + 1, body.endPosition.row + 1] : undefined });
      }
    }
    for (let i = n.namedChildren.length - 1; i >= 0; i--) {
      const c = n.namedChildren[i];
      if (c) stack.push(c);
    }
  }
  entries.sort((a, b) => a.line - b.line);
  return { entries, defaultExport };
}

export function langFor(path: string): Lang | null {
  for (const [ext, lang] of EXT_TO_LANG) if (path.endsWith(ext)) return lang;
  return null;
}

/** Code in languages codeistory can't read yet, by extension, so `cis index` can say what it left out. */
const OTHER_CODE = new Set([".go", ".rs", ".java", ".scala", ".rb", ".php", ".cs", ".fs", ".c", ".h", ".cc", ".cpp", ".hpp", ".m", ".mm", ".dart", ".ex", ".exs", ".erl", ".lua", ".clj", ".hs", ".ml", ".zig", ".vue", ".svelte", ".r", ".jl", ".groovy"]);

export const SUPPORTED_LANGUAGES = "Python, TypeScript, JavaScript, Swift and Kotlin";

/** Files of code it skipped, by extension, most first: [[".go", 120], [".rs", 4]]. Vendored and generated folders don't count. */
export function skippedCode(paths: string[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const p of paths) {
    const ext = /\.[A-Za-z0-9]+$/.exec(p)?.[0].toLowerCase();
    if (!ext || !OTHER_CODE.has(ext) || p.split("/").slice(0, -1).some((d) => SKIP_DIRS.has(d))) continue;
    counts.set(ext, (counts.get(ext) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export const isTestPath = (path: string) => TEST_PATH.test(path) || NATIVE_TEST_PATH.test(path);

const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".expo", "vendor", "__pycache__", ".venv", "venv", "Pods", ".build", "DerivedData", ".gradle", "Carthage", "coverage", "htmlcov", "playwright-report", "test-results", "storybook-static", "_site", "public/build"]);

/** Files worth indexing: a supported language, not generated, not vendored. */
export function isSourcePath(path: string): boolean {
  if (!langFor(path) || path.endsWith(".d.ts") || /\.(min|bundle)\.js$/.test(path)) return false;
  return !path.split("/").slice(0, -1).some((p) => SKIP_DIRS.has(p));
}

const parsers = new Map<Lang, Parser>();

/** Load the grammars once. Every other function here is synchronous after this resolves. */
export async function initParsers(): Promise<void> {
  if (parsers.size) return;
  await Parser.init();
  const files: Record<Lang, string> = {
    python: "tree-sitter-python/tree-sitter-python.wasm",
    typescript: "tree-sitter-typescript/tree-sitter-typescript.wasm",
    tsx: "tree-sitter-typescript/tree-sitter-tsx.wasm",
    // tree-sitter-swift's npm package has no WebAssembly build, so the release's build is kept in grammars/
    swift: fileURLToPath(new URL("../grammars/tree-sitter-swift.wasm", import.meta.url)),
    kotlin: "@tree-sitter-grammars/tree-sitter-kotlin/tree-sitter-kotlin.wasm",
  };
  for (const [lang, file] of Object.entries(files) as [Lang, string][]) {
    const p = new Parser();
    p.setLanguage(await Language.load(file.startsWith("/") || /^[A-Za-z]:[\\/]/.test(file) ? file : require.resolve(file)));
    parsers.set(lang, p);
  }
}

// Whitespace-insensitive, so a reformat alone doesn't look like a change.
const bodyHash = (text: string) => createHash("sha1").update(text.replace(/\s+/g, "")).digest("hex").slice(0, 16);

function signature(node: Node, body: Node | null): string {
  let src = node.text;
  if (body) src = src.slice(0, body.startIndex - node.startIndex);
  return src.split(/\s+/).join(" ").trim().slice(0, 200);
}

const field = (n: Node | null | undefined, name: string) => n?.childForFieldName(name) ?? null;
const text = (n: Node | null | undefined) => n?.text ?? "";
const kids = (n: Node) => n.children.filter((c): c is Node => c !== null);
const namedKids = (n: Node) => n.namedChildren.filter((c): c is Node => c !== null);

// ---------------------------------------------------------------- TypeScript / JS

const TS_FN_VALUES = new Set(["arrow_function", "function_expression", "function", "generator_function"]);

function tsCallName(node: Node): string | null {
  if (node.type === "call_expression" || node.type === "new_expression") {
    const fn = field(node, "function") ?? field(node, "constructor");
    if (!fn) return null;
    if (fn.type === "identifier") return fn.text;
    if (fn.type === "member_expression") return text(field(fn, "property")) || null;
    return null;
  }
  if (node.type === "jsx_opening_element" || node.type === "jsx_self_closing_element") {
    const name = field(node, "name");
    if (name && (name.type === "identifier" || name.type === "member_expression")) {
      const n = name.text.split(".").at(-1)!;
      return /^[A-Z]/.test(n) ? n : null; // <div> is not a call
    }
  }
  return null;
}

function tsDocLines(node: Node): [number, number] | undefined {
  let target = node;
  while (target.parent && ["export_statement", "lexical_declaration", "variable_declaration", "variable_declarator"].includes(target.parent.type)) target = target.parent;
  const prev = target.previousNamedSibling;
  return prev && prev.type === "comment" && prev.text.startsWith("/**") ? [prev.startPosition.row + 1, prev.endPosition.row + 1] : undefined;
}

function pyDocLines(body: Node | null): [number, number] | undefined {
  const first = body ? namedKids(body)[0] : undefined;
  return first && first.type === "expression_statement" && namedKids(first)[0]?.type === "string" ? [first.startPosition.row + 1, first.endPosition.row + 1] : undefined;
}

function tsHasDoc(node: Node): boolean {
  let target = node;
  // Walk up through wrappers the doc comment sits above.
  while (
    target.parent &&
    ["export_statement", "lexical_declaration", "variable_declaration", "variable_declarator"].includes(target.parent.type)
  ) {
    target = target.parent;
  }
  const prev = target.previousNamedSibling;
  return !!prev && prev.type === "comment" && prev.text.startsWith("/**");
}

function tsExported(node: Node): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === "export_statement") return true;
    if (p.type === "program" || p.type === "statement_block") return false; // not exported, or inside a function
    // class_body keeps walking: a method is exported if its class is
  }
  return false;
}

function tsFnInfo(node: Node): [string, Node, Node | null] | null {
  const t = node.type;
  if (t === "function_declaration" || t === "generator_function_declaration" || t === "method_definition") {
    return [text(field(node, "name")), node, field(node, "body")];
  }
  if (t === "variable_declarator") {
    const value = field(node, "value");
    const name = field(node, "name");
    if (value && name?.type === "identifier") {
      // unwrap memo(...), forwardRef(...), useCallback(...)
      let inner = value;
      if (inner.type === "call_expression") {
        const first = namedKids(field(inner, "arguments") ?? inner)[0];
        if (first) inner = first;
      }
      if (TS_FN_VALUES.has(inner.type)) return [name.text, node, field(inner, "body")];
    }
  }
  if (t === "public_field_definition") {
    const value = field(node, "value");
    if (value && TS_FN_VALUES.has(value.type)) return [text(field(node, "name")), node, field(value, "body")];
  }
  return null;
}

function tsWalk(
  root: Node,
  functions: Fn[],
  fileCalls: string[],
  imports: string[],
  aliases: Map<string, string>,
  reexports: string[],
) {
  const stack: [Node, string, Fn | null][] = [[root, "", null]];
  while (stack.length) {
    const [node, prefix, current] = stack.pop()!;
    const t = node.type;
    if (t === "export_statement" && field(node, "source")) {
      // export * from './x' · export { a } from './y': a barrel; callers importing it reach these modules
      const spec = text(field(node, "source")).replace(/^['"]|['"]$/g, "");
      reexports.push(spec);
      imports.push(spec);
      continue;
    }
    if (t === "import_statement") {
      imports.push(text(field(node, "source")).replace(/^['"]|['"]$/g, ""));
      // import { serveStatic as base } from '.': calls to base() are calls to serveStatic()
      for (const spec of node.descendantsOfType("import_specifier")) {
        const name = field(spec, "name");
        const alias = field(spec, "alias");
        if (name && alias) aliases.set(alias.text, name.text);
      }
      continue;
    }
    if (t === "call_expression" && field(node, "function")?.type === "import") {
      // import("./x"): a lazy import is still an import (tests often load the module under test this way)
      const arg = namedKids(field(node, "arguments") ?? node)[0];
      if (arg && /^['"`][^'"`$]+['"`]$/.test(arg.text)) imports.push(arg.text.slice(1, -1));
    }
    const call = tsCallName(node);
    if (call) {
      (current ? current.calls : fileCalls).push(call);
      if (t === "call_expression" && call === "require") {
        const arg = namedKids(field(node, "arguments") ?? node)[0];
        if (arg) imports.push(arg.text.replace(/^['"`]|['"`]$/g, ""));
      }
    }
    let nextPrefix = prefix;
    let nextCurrent = current;
    if (t === "class_declaration" || t === "class" || t === "abstract_class_declaration") {
      const cname = text(field(node, "name"));
      if (cname) nextPrefix = `${prefix}${cname}.`;
    }
    const info = tsFnInfo(node);
    if (info) {
      const [name, measured, body] = info;
      let kind: Fn["kind"] = t === "method_definition" || t === "public_field_definition" ? "method" : "function";
      if (kind === "function" && /^[A-Z]/.test(name)) kind = "component";
      const fn: Fn = {
        name: `${prefix}${name}`,
        short: name,
        kind,
        start: measured.startPosition.row + 1,
        end: measured.endPosition.row + 1,
        signature: signature(measured, body),
        bodyHash: bodyHash(measured.text),
        implHash: bodyHash((body ?? measured).text),
        hasDoc: tsHasDoc(measured),
        docLines: tsDocLines(measured),
        exported: tsExported(measured),
        nested: current !== null,
        calls: [],
      };
      functions.push(fn);
      nextPrefix = `${prefix}${name}.`;
      nextCurrent = fn;
    }
    const children = kids(node);
    for (let i = children.length - 1; i >= 0; i--) stack.push([children[i], nextPrefix, nextCurrent]);
  }
}

// ---------------------------------------------------------------- Python

function pyCallName(node: Node): string | null {
  if (node.type !== "call") return null;
  const fn = field(node, "function");
  if (!fn) return null;
  if (fn.type === "identifier") return fn.text;
  if (fn.type === "attribute") return text(field(fn, "attribute")) || null;
  return null;
}

function pyHasDoc(body: Node | null): boolean {
  const first = body ? namedKids(body)[0] : undefined;
  return !!first && first.type === "expression_statement" && namedKids(first)[0]?.type === "string";
}

function pyWalk(root: Node, functions: Fn[], fileCalls: string[], imports: string[], aliases: Map<string, string>) {
  const stack: [Node, string, Fn | null, boolean][] = [[root, "", null, false]];
  while (stack.length) {
    const [node, prefix, current, inClass] = stack.pop()!;
    const t = node.type;
    if (t === "import_statement" || t === "import_from_statement") {
      const mod = field(node, "module_name");
      if (mod) imports.push(mod.text);
      else for (const c of namedKids(node)) if (c.type === "dotted_name") imports.push(c.text);
      // from x import parse as p: calls to p() are calls to parse()
      for (const a of namedKids(node)) {
        if (a.type !== "aliased_import") continue;
        const name = field(a, "name")?.text.split(".").at(-1);
        const alias = field(a, "alias")?.text;
        if (name && alias) aliases.set(alias, name);
      }
      continue;
    }
    const call = pyCallName(node);
    if (call) (current ? current.calls : fileCalls).push(call);

    let nextPrefix = prefix;
    let nextCurrent = current;
    let nextInClass = false;
    if (t === "class_definition") {
      nextPrefix = `${prefix}${text(field(node, "name"))}.`;
      nextInClass = true;
    } else if (t === "function_definition") {
      const name = text(field(node, "name"));
      const body = field(node, "body");
      const measured = node.parent?.type === "decorated_definition" ? node.parent : node;
      const fn: Fn = {
        name: `${prefix}${name}`,
        short: name,
        kind: inClass ? "method" : "function",
        start: measured.startPosition.row + 1,
        end: measured.endPosition.row + 1,
        signature: signature(node, body),
        bodyHash: bodyHash(node.text),
        implHash: bodyHash((body ?? node).text),
        hasDoc: pyHasDoc(body),
        docLines: pyDocLines(body),
        exported: !name.startsWith("_") && current === null,
        nested: current !== null,
        calls: [],
      };
      functions.push(fn);
      nextPrefix = `${prefix}${name}.`;
      nextCurrent = fn;
    } else if (t === "block" && inClass) {
      nextInClass = true;
    }
    const children = kids(node);
    for (let i = children.length - 1; i >= 0; i--) stack.push([children[i], nextPrefix, nextCurrent, nextInClass]);
  }
}

// Recent trees, by file and content: views ask for one function's flow at a time, and a file has many functions.
// Freed (WASM memory isn't collected) when they fall out.
const trees = new Map<string, ReturnType<Parser["parse"]>>();
const TREES_MAX = 48;

/** A syntax tree shared between callers: never `delete()` it, the cache does. */
export function sharedTree(path: string, source: string) {
  const key = `${path}\0${source.length}\0${createHash("sha1").update(source).digest("hex")}`;
  const hit = trees.get(key);
  if (hit) {
    trees.delete(key);
    trees.set(key, hit); // most recent last
    return hit;
  }
  const tree = parseTree(path, source);
  if (trees.size >= TREES_MAX) {
    const [k, old] = trees.entries().next().value!;
    trees.delete(k);
    old?.delete();
  }
  trees.set(key, tree);
  return tree;
}

/** The raw syntax tree, for views that need more than the facts (control flow). Caller must `tree.delete()`. */
export function parseTree(path: string, source: string) {
  if (/\.html?$/i.test(path)) source = htmlScripts(source).js;
  const lang = langFor(path);
  const parser = lang ? parsers.get(lang) : undefined;
  if (!parser) throw new Error("initParsers() has not run");
  return parser.parse(source);
}

const extra = (pageRefs: string[], skippedScripts: string[], guards: [number, number, string[]][] = []) => ({ ...(pageRefs.length ? { pageRefs } : {}), ...(skippedScripts.length ? { skippedScripts } : {}), ...(guards.length ? { guards } : {}) });

const APPLE = ["iOS", "tvOS", "macOS", "watchOS", "visionOS"];

/**
 * Swift's #if os(iOS) / #elseif / #else / #endif blocks as line ranges and the platforms each builds for
 * (os(iOS) || os(tvOS), !os(tvOS), and nesting understood). Lines outside any os() block aren't listed.
 */
export function osGuards(source: string): [number, number, string[]][] {
  const out: [number, number, string[]][] = [];
  const stack: { start: number; allowed: Set<string> | null; taken: Set<string>; os: boolean }[] = [];
  const parseCond = (c: string): Set<string> | null => {
    if (!/\bos\(/.test(c)) return null; // a condition about something else (DEBUG, canImport): not a platform
    const ors = c.split("||").map((part) => {
      const neg = /!\s*os\(/.test(part);
      const names = [...part.matchAll(/os\((\w+)\)/g)].map((m) => m[1]);
      return neg ? APPLE.filter((p) => !names.includes(p)) : names;
    });
    return new Set(ors.flat().map((p) => (p === "OSX" ? "macOS" : p)));
  };
  const lines = source.split("\n");
  const current = () => {
    let s: string[] | null = null;
    for (const f of stack) if (f.allowed) s = s ? (s as string[]).filter((x: string) => f.allowed!.has(x)) : [...f.allowed];
    return s ? new Set<string>(s) : null;
  };
  const close = (end: number) => {
    const f = stack[stack.length - 1];
    if (f?.os) {
      const s = current();
      if (s && end >= f.start) out.push([f.start, end, [...s]]);
    }
  };
  lines.forEach((l, i) => {
    const t = l.trim();
    const m = /^#(if|elseif)\s+(.*)$/.exec(t);
    if (m && m[1] === "if") {
      const a = parseCond(m[2]);
      stack.push({ start: i + 2, allowed: a, taken: new Set(a ?? []), os: !!a });
    } else if (m && m[1] === "elseif" && stack.length) {
      close(i);
      const f = stack[stack.length - 1];
      const a = parseCond(m[2]);
      f.allowed = a ? new Set([...a].filter((p) => !f.taken.has(p))) : null;
      for (const p of a ?? []) f.taken.add(p);
      f.os = f.os || !!a;
      f.start = i + 2;
    } else if (t.startsWith("#else") && stack.length) {
      close(i);
      const f = stack[stack.length - 1];
      f.allowed = f.os ? new Set(APPLE.filter((p) => !f.taken.has(p))) : null;
      f.start = i + 2;
    } else if (t.startsWith("#endif") && stack.length) {
      close(i);
      stack.pop();
    }
  });
  return out;
}

export function parseFile(path: string, source: string): FileFacts | null {
  const lang = langFor(path);
  if (!lang) return null;
  // which HTML pages this file names ("phone.html"): a web view or a server loading it makes the page a screen
  // (as written: "phone.html" or "shared/phone.html"; "/index.html" is a URL a server answers, not a file name)
  const pageRefs = [...new Set([...source.matchAll(/["'`]((?:[\w.-]+\/)*[\w-]+\.html?)["'`]/g)].map((m) => m[1]).filter((r) => !r.startsWith("/")))];
  let skippedScripts: string[] = [];
  if (/\.html?$/i.test(path)) ({ js: source, skipped: skippedScripts } = htmlScripts(source));
  const guards = lang === "swift" ? osGuards(source) : [];
  const parser = parsers.get(lang);
  if (!parser) throw new Error("initParsers() has not run");
  const tree = parser.parse(source);
  if (!tree) return null;
  const functions: Fn[] = [];
  const fileCalls: string[] = [];
  const imports: string[] = [];
  const aliases = new Map<string, string>();
  const reexports: string[] = [];
  if (lang === "python") pyWalk(tree.rootNode, functions, fileCalls, imports, aliases);
  else if (isNative(lang)) nativeWalk(tree.rootNode, lang, functions, fileCalls, imports, aliases);
  else tsWalk(tree.rootNode, functions, fileCalls, imports, aliases, reexports);
  // A package's __init__.py is its barrel: `from .client import Client` makes Client importable from the package.
  if (lang === "python" && /(^|\/)__init__\.py$/.test(path)) reexports.push(...imports);
  const { entries, defaultExport } = isNative(lang) ? { entries: nativeEntries(tree.rootNode, lang), defaultExport: undefined } : findEntries(tree.rootNode, lang);
  // Swift imports name whole modules and Kotlin's name packages, not files: no per-name bindings
  const bindings = isNative(lang) ? [] : importBindings(tree.rootNode, lang);
  tree.delete(); // WASM memory isn't garbage-collected
  if (aliases.size) {
    const real = (c: string) => aliases.get(c) ?? c;
    for (const fn of functions) fn.calls = fn.calls.map(real);
    return { path, lang, isTest: isTestPath(path), functions, fileCalls: fileCalls.map(real), imports, reexports, entries, defaultExport, bindings, ...extra(pageRefs, skippedScripts, guards) };
  }
  return { path, lang, isTest: isTestPath(path), functions, fileCalls, imports, reexports, entries, defaultExport, bindings, ...extra(pageRefs, skippedScripts, guards) };
}
