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
import { Language, Parser, type Node, type Tree } from "web-tree-sitter";
import { nativeEntries, nativeWalk, supertypes } from "./parse-native.ts";

const require = createRequire(import.meta.url);

/**
 * Bumped whenever what parseFile returns changes (a new language, entry kind or field), so an upgrade re-parses
 * instead of serving facts cached by the old version.
 */
export const FACTS_VERSION = "12";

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
  own?: boolean; // of a JavaScript module that never exports it or hands it on, only calls it: no other file can call it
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
  unread?: number; // lines the parser couldn't make sense of, so what's in them isn't in the index
  types?: TypeFact[]; // classes and what they extend, to compare ones of a kind (src/siblings.ts)
  skippedScripts?: string[]; // in an HTML file: script blocks of types it doesn't read (<script type="text/x-template">)
}

/** A class, struct, interface or protocol, and what it extends or implements, as written. */
export interface TypeFact {
  name: string; // qualified as its methods are: Outer.Inner
  line: number;
  supers: string[]; // bare names: `extends ui.Panel<T>` → Panel
  abstract: boolean; // never made itself: an interface, a protocol, an abstract class
  hooks: string[]; // methods it defines that do nothing, for others to fill in: `open fun left(name: String) {}`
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
// Kotlin's soft keywords, modifiers in front of a declaration and ordinary names anywhere else
const NAMES = "open|sealed|data|inner|value|inline|enum|annotation|final|operator|infix|external|internal|const|abstract|expect|actual";
// used as a name: an operator, a bracket or the end of an argument comes next, or it ends a line that was mid-expression
const SOFT = new RegExp(`\\b(?:${NAMES})\\b(?=\\s*(?:[.,?)\\]};:=<>*/%+\\-|&\\[({]|!=|!!|(?:in|is|as|to|until|downTo|step|and|or|else)\\b))|(?<=[=(,.:?&|+\\-]\\s*|\\breturn\\s+)(?:${NAMES})(?=[ \\t]*(?:\\r?\\n|$))`, "g");

const errorLines = (root: Node): number => {
  let n = 0;
  const walk = (x: Node) => {
    if (x.isError) n += x.endPosition.row - x.startPosition.row + 1;
    else if (x.isMissing) n += 1;
    else if (x.hasError) for (const c of x.children) if (c) walk(c);
  };
  walk(root);
  return n;
};

/**
 * Parse, working around what a grammar gets wrong. tree-sitter's Kotlin grammar reads `open.votes`, with `open` a
 * variable, as the modifier of a declaration that never comes, and can lose the rest of the file to it. A Kotlin or
 * Swift file with errors is parsed again from a repaired copy. Every character keeps its place in the copy, so node
 * positions are the same, and the tree's text is read from the real source.
 */
function parseWith(lang: Lang, source: string): { tree: Tree; unread: number } | null {
  const parser = parsers.get(lang);
  if (!parser) throw new Error("initParsers() has not run");
  const tree = parser.parse(source);
  if (!tree) return null;
  if (!tree.rootNode.hasError) return { tree, unread: 0 };
  const errors = errorLines(tree.rootNode);
  if (!isNative(lang)) return { tree, unread: errors };
  let fixed = repairs.get(source);
  if (!fixed) {
    fixed = repair(lang, parser, source, errors);
    if (repairs.size >= 500) repairs.delete(repairs.keys().next().value!);
    repairs.set(source, fixed);
  }
  const again = fixed.text === source ? null : parser.parse(fixed.text);
  if (!again) return { tree, unread: errors };
  tree.delete();
  (again as unknown as { textCallback: (at: number) => string }).textCallback = (at) => source.slice(at);
  return { tree: again, unread: fixed.unread };
}

interface Repair {
  text: string;
  unread: number; // lines the parser still can't use
}
const repairs = new Map<string, Repair>(); // by source, so each file is worked out once

/** The same file with as little of it changed as the parser needs, every character in its place. */
function repair(lang: Lang, parser: Parser, source: string, errors: number): Repair {
  const measure = (text: string) => {
    const t = parser.parse(text);
    if (!t) return Infinity;
    const n = errorLines(t.rootNode);
    t.delete();
    return n;
  };
  let best = source;
  if (lang === "kotlin") {
    const swapped = source.replace(SOFT, (w) => `${w.slice(0, -1)}_`);
    const n = swapped === source ? errors : measure(swapped);
    if (n < errors) [best, errors] = [swapped, n];
  }
  if (errors < 3) return { text: best, unread: errors };
  // In a long file the parser can lose its way over code it reads fine alone. Start with every body and
  // value blank, then put back all that don't bring errors with them.
  const parts = pieces(best, lang);
  const blank = (skip: Set<number>) => {
    let out = "";
    let at = 0;
    parts.forEach((p, i) => {
      if (!skip.has(i)) return;
      const empty = best.slice(p.from, p.to).replace(/[^\r\n]/g, " ");
      out += best.slice(at, p.from) + (p.value ? empty.replace(" ", "0") : empty);
      at = p.to;
    });
    return out + best.slice(at);
  };
  const out = new Set(parts.keys());
  const floor = measure(blank(out));
  if (floor >= errors) return { text: best, unread: errors };
  let tries = 150; // a file that's hopeless isn't worth more
  const putBack = (group: number[]) => {
    if (tries-- <= 0) return;
    for (const i of group) out.delete(i);
    if (measure(blank(out)) <= floor) return;
    for (const i of group) out.add(i);
    if (group.length === 1) return;
    const half = group.length >> 1;
    putBack(group.slice(0, half));
    putBack(group.slice(half));
  };
  putBack([...parts.keys()]);
  const lost = [...out].reduce((n, i) => n + best.slice(parts[i].from, parts[i].to).split("\n").length, 0);
  return floor + lost < errors ? { text: blank(out), unread: floor + lost } : { text: best, unread: errors };
}

interface Piece {
  from: number;
  to: number;
  value: boolean; // an expression after "=", which can't be left empty
}

/** The bodies and values in a file, outermost only, found without a parser: what's between a function's braces, or after a declaration's "=". */
function pieces(source: string, lang: Lang): Piece[] {
  // comments and strings can hold braces: blank them first (a template's ${…} goes with its string)
  const code = source
    .replace(/\/\*[^]*?\*\/|\/\/[^\n]*|"""[^]*?"""|"(?:\\[^]|\$\{(?:[^{}]|\{[^{}]*\})*\}|[^"\\\n])*"|'(?:\\u[0-9a-fA-F]{4}|\\.|[^'\\\n])'/g, (m) => m.replace(/[^\r\n]/g, "_"))
    // a comma between type arguments doesn't end anything: Map<String, Int>()
    .replace(/(?<=\w)<[\w ,.?*<>]*>/g, (m) => "_".repeat(m.length));
  const starts = lang === "kotlin" ? /\b(?:fun|val|var|get|set)\b/g : /\b(?:func|init|let|var)\b/g;
  const out: Piece[] = [];
  const CLOSE = ")]}";
  for (let m = starts.exec(code); m; m = starts.exec(code)) {
    let depth = 0;
    let i = m.index + m[0].length;
    let found = "";
    for (; i < code.length && !found; i++) {
      const c = code[i];
      if (c === "(" || c === "[") depth++;
      else if (CLOSE.includes(c) && --depth < 0) break;
      else if (depth === 0) {
        if (c === "," || c === ";") break;
        if (c === "{" || (c === "=" && code[i + 1] !== "=")) found = c;
        else if (c === "\n" && !/^\s*(?:where\b|:|=|\{)/.test(code.slice(i + 1, i + 200))) break;
      }
    }
    if (!found) continue;
    const from = i;
    if (found === "{") {
      for (depth = 1; i < code.length && depth; i++) depth += code[i] === "{" ? 1 : code[i] === "}" ? -1 : 0;
      if (depth) continue;
      out.push({ from, to: i - 1, value: false });
    } else {
      // to the end of the expression: a line break that nothing carries on from
      for (; i < code.length; i++) {
        const c = code[i];
        if ("([{".includes(c)) depth++;
        else if (CLOSE.includes(c)) {
          if (--depth < 0) break;
        } else if (depth === 0 && (c === ";" || c === ",")) break;
        else if (depth === 0 && c === "\n" && !/(?:[=+\-*/%(,.?:&|<>]|\b(?:in|is|as|else|return))\s*$/.test(code.slice(Math.max(from, i - 40), i)) && code.slice(from, i).trim() && !/^\s*(?:[.?:*/%]|&&|\|\||[+-]\s|else\b|as\b|in\b)/.test(code.slice(i + 1, i + 200))) break;
      }
      if (code.slice(from, i).trim()) out.push({ from, to: i, value: true });
    }
    starts.lastIndex = i;
  }
  return out;
}

export function parseTree(path: string, source: string) {
  if (/\.html?$/i.test(path)) source = htmlScripts(source).js;
  const lang = langFor(path);
  if (!lang) throw new Error(`no grammar for ${path}`);
  return parseWith(lang, source)?.tree ?? null;
}

const TYPE_NODES = new Set(["class_declaration", "abstract_class_declaration", "interface_declaration", "object_declaration", "protocol_declaration", "class_definition", "class"]);
const bareType = (t: string) => t.replace(/<[^]*$/, "").split(".").at(-1)!.trim();

/** Every named type in a file, for siblings.ts. An extension adds to a type instead of being one, so it's left out. */
function typesOf(root: Node, lang: Lang): TypeFact[] {
  const out: TypeFact[] = [];
  const walk = (n: Node, prefix: string) => {
    let inside = prefix;
    const name = TYPE_NODES.has(n.type) && !/^extension\b/.test(n.text.slice(0, 300).replace(/^(?:@\w+\s+|(?:public|private|fileprivate|internal|open)\s+)*/, "")) ? text(field(n, "name")) : "";
    if (name) {
      inside = `${prefix}${name}.`;
      const head = n.text.slice(0, (field(n, "body") ?? n.namedChildren.find((c) => c && /_body$/.test(c.type)))?.startIndex! - n.startIndex || undefined);
      let supers: string[];
      if (lang === "python") supers = namedKids(field(n, "superclasses") ?? n).filter((c) => field(n, "superclasses") && (c.type === "identifier" || c.type === "attribute" || c.type === "subscript")).map((c) => bareType(c.text.replace(/\[[^]*$/, "")));
      else if (isNative(lang)) supers = supertypes(n, lang).map(bareType);
      else {
        const parts = n.descendantsOfType(["extends_clause", "implements_clause", "extends_type_clause"]).filter((c): c is Node => !!c && (c.parent?.id === n.id || c.parent?.parent?.id === n.id));
        supers = parts.flatMap((c) => namedKids(c).filter((k) => k.type !== "type_arguments").map((k) => bareType(k.text)));
      }
      const pyAbstract = lang === "python" && (supers.includes("ABC") || supers.includes("Protocol") || /metaclass\s*=\s*\w*ABCMeta/.test(head));
      out.push({
        name: inside.slice(0, -1),
        line: n.startPosition.row + 1,
        supers: [...new Set(supers.filter((x) => /^\w+$/.test(x)))],
        abstract: pyAbstract || n.type === "protocol_declaration" || n.type === "interface_declaration" || n.type === "abstract_class_declaration" || (lang === "kotlin" && /(?:^|\s)(?:abstract|sealed|interface)\s/.test(head.split("(")[0])),
        hooks: hooksOf(n, lang),
      });
    }
    for (const c of namedKids(n)) walk(c, inside);
  };
  walk(root, "");
  return out;
}

const PY_NOTHING = /^(?:pass|\.\.\.|return(?:\s+None)?)$/;

/** Methods a type defines with nothing in them. */
function hooksOf(type: Node, lang: Lang): string[] {
  const body = field(type, "body") ?? type.namedChildren.find((c) => c && /_body$/.test(c.type)) ?? null;
  const out: string[] = [];
  for (const m of body ? namedKids(body) : []) {
    const fn = m.type === "decorated_definition" ? field(m, "definition") : m;
    if (!fn || !["function_declaration", "method_definition", "function_definition"].includes(fn.type)) continue;
    const name = text(field(fn, "name")).replace(/^`|`$/g, "");
    const code = field(fn, "body") ?? namedKids(fn).find((c) => c.type === "function_body");
    if (!name || !code || /^(?:constructor|init|__\w+__)$/.test(name) || (lang === "python" && /@\w*\.?abstract/.test(m.text.slice(0, 200)))) continue;
    const lines = lang === "python" ? namedKids(code).filter((c) => c.type !== "comment" && !(c.type === "expression_statement" && namedKids(c)[0]?.type === "string")).map((c) => c.text) : [];
    if (lang === "python" ? lines.every((l) => PY_NOTHING.test(l)) : /^\{\s*(?:return;?\s*)?\}$/.test(code.text.replace(/\/\*[^]*?\*\/|\/\/[^\n]*/g, ""))) out.push(name);
  }
  return out;
}

const extra = (pageRefs: string[], skippedScripts: string[], guards: [number, number, string[]][] = [], unread = 0, types: TypeFact[] = []) => ({ ...(unread ? { unread } : {}), ...(types.length ? { types } : {}), ...(pageRefs.length ? { pageRefs } : {}), ...(skippedScripts.length ? { skippedScripts } : {}), ...(guards.length ? { guards } : {}) });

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

/** Functions only their own module can call: not exported, and named nowhere in it except where they're called. */
function markOwn(source: string, functions: Fn[]) {
  const lines = source.replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
  if (!/^\s*(import|export)\b/m.test(lines)) return; // a plain script's functions are everybody's
  for (const fn of functions) {
    if (fn.exported || fn.nested || fn.kind === "method" || fn.name !== fn.short || !/^[A-Za-z_$][\w$]*$/.test(fn.name)) continue;
    const word = fn.name.replace(/\$/g, "\\$&");
    const named = [...lines.matchAll(new RegExp(`(?<![\\w$.])${word}(?![\\w$])`, "g"))];
    const called = named.filter((m) => /^\s*\(/.test(lines.slice(m.index + fn.name.length, m.index + fn.name.length + 20)));
    const made = named.filter((m) => /\b(const|let|var)\s+$/.test(lines.slice(Math.max(0, m.index - 12), m.index)));
    if (named.length === called.length + made.length) fn.own = true;
  }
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
  const parsed = parseWith(lang, source);
  if (!parsed) return null;
  const { tree, unread } = parsed;
  const functions: Fn[] = [];
  const fileCalls: string[] = [];
  const imports: string[] = [];
  const aliases = new Map<string, string>();
  const reexports: string[] = [];
  if (lang === "python") pyWalk(tree.rootNode, functions, fileCalls, imports, aliases);
  else if (isNative(lang)) nativeWalk(tree.rootNode, lang, functions, fileCalls, imports, aliases);
  else {
    tsWalk(tree.rootNode, functions, fileCalls, imports, aliases, reexports);
    markOwn(source, functions);
  }
  // A package's __init__.py is its barrel: `from .client import Client` makes Client importable from the package.
  if (lang === "python" && /(^|\/)__init__\.py$/.test(path)) reexports.push(...imports);
  const { entries, defaultExport } = isNative(lang) ? { entries: nativeEntries(tree.rootNode, lang), defaultExport: undefined } : findEntries(tree.rootNode, lang);
  // Swift imports name whole modules and Kotlin's name packages, not files: no per-name bindings
  const bindings = isNative(lang) ? [] : importBindings(tree.rootNode, lang);
  const types = typesOf(tree.rootNode, lang);
  tree.delete(); // WASM memory isn't garbage-collected
  if (aliases.size) {
    const real = (c: string) => aliases.get(c) ?? c;
    for (const fn of functions) fn.calls = fn.calls.map(real);
    return { path, lang, isTest: isTestPath(path), functions, fileCalls: fileCalls.map(real), imports, reexports, entries, defaultExport, bindings, ...extra(pageRefs, skippedScripts, guards, unread, types) };
  }
  return { path, lang, isTest: isTestPath(path), functions, fileCalls, imports, reexports, entries, defaultExport, bindings, ...extra(pageRefs, skippedScripts, guards, unread, types) };
}
