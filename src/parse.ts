/**
 * Extract functions, their calls and their docs from source files with tree-sitter (WASM build).
 *
 * This is the exact layer: syntax only, no types and no meaning. Everything here is a fact that comes out
 * the same on every run. Which function a call actually reaches is decided later, approximately, in
 * links.ts. What a function is for is out of reach for code altogether (see docs/DESIGN.md).
 */

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { Language, Parser, type Node } from "web-tree-sitter";

const require = createRequire(import.meta.url);

export type Lang = "python" | "typescript" | "tsx";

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
];

const TEST_PATH = new RegExp(
  String.raw`(^|/)(__tests__|__mocks__|tests?|e2e)/|\.(test|spec)\.[a-z]+$|(^|/)test_[^/]*\.py$|_test\.py$` +
    String.raw`|(^|/)(test-?helpers?|test-?utils|setup-?tests|jest\.setup|conftest)\.[a-z]+$`,
  "i",
);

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
}

export function langFor(path: string): Lang | null {
  for (const [ext, lang] of EXT_TO_LANG) if (path.endsWith(ext)) return lang;
  return null;
}

export const isTestPath = (path: string) => TEST_PATH.test(path);

const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".expo", "vendor", "__pycache__", ".venv", "venv", "Pods"]);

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
  };
  for (const [lang, file] of Object.entries(files) as [Lang, string][]) {
    const p = new Parser();
    p.setLanguage(await Language.load(require.resolve(file)));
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

/** The raw syntax tree, for views that need more than the facts (control flow). Caller must `tree.delete()`. */
export function parseTree(path: string, source: string) {
  const lang = langFor(path);
  const parser = lang ? parsers.get(lang) : undefined;
  if (!parser) throw new Error("initParsers() has not run");
  return parser.parse(source);
}

export function parseFile(path: string, source: string): FileFacts | null {
  const lang = langFor(path);
  if (!lang) return null;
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
  else tsWalk(tree.rootNode, functions, fileCalls, imports, aliases, reexports);
  // A package's __init__.py is its barrel: `from .client import Client` makes Client importable from the package.
  if (lang === "python" && /(^|\/)__init__\.py$/.test(path)) reexports.push(...imports);
  tree.delete(); // WASM memory isn't garbage-collected
  if (aliases.size) {
    const real = (c: string) => aliases.get(c) ?? c;
    for (const fn of functions) fn.calls = fn.calls.map(real);
    return { path, lang, isTest: isTestPath(path), functions, fileCalls: fileCalls.map(real), imports, reexports };
  }
  return { path, lang, isTest: isTestPath(path), functions, fileCalls, imports, reexports };
}
