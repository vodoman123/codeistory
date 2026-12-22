/**
 * Swift and Kotlin: functions, calls, docs, imports and entry points, from tree-sitter, like parse.ts does for
 * TypeScript and Python. Same rules: syntax only, the same facts on every run.
 *
 * What counts as a function: declared functions and initializers, computed properties and getters (SwiftUI's
 * `body` is one), and properties whose value is a closure. A SwiftUI view's `body` and a type's initializers
 * answer to the type's name, so `HomeView()` and `Room(x: 1)` link to them the way `<Home />` links to a
 * React component.
 */

import { createHash } from "node:crypto";
import type { Node } from "web-tree-sitter";
import type { EntryFact, Fn } from "./parse.ts";

export type NativeLang = "swift" | "kotlin";

const field = (n: Node | null | undefined, name: string) => n?.childForFieldName(name) ?? null;
const text = (n: Node | null | undefined) => n?.text ?? "";
const namedKids = (n: Node | null | undefined) => (n ? n.namedChildren.filter((c): c is Node => c !== null) : []);
const bodyHash = (s: string) => createHash("sha1").update(s.replace(/\s+/g, "")).digest("hex").slice(0, 16);
const untick = (s: string) => s.replace(/^`|`$/g, "");

function signature(node: Node, body: Node | null): string {
  let src = node.text;
  if (body) src = src.slice(0, body.startIndex - node.startIndex);
  return src.split(/\s+/).join(" ").trim().slice(0, 200);
}

// ---------------------------------------------------------------- shared shape

const SWIFT_TYPES = new Set(["class_declaration", "protocol_declaration"]);
const KOTLIN_TYPES = new Set(["class_declaration", "object_declaration", "companion_object"]);

/** The callee's bare name: `foo()` → foo, `a.b.foo()` → foo, `Room(x: 1)` → Room. */
export function nativeCallName(node: Node): string | null {
  if (node.type !== "call_expression") return null;
  const callee = namedKids(node)[0];
  if (!callee) return null;
  if (callee.type === "simple_identifier" || callee.type === "identifier") return untick(callee.text);
  if (callee.type === "navigation_expression") {
    // Swift: navigation_suffix(suffix: simple_identifier). Kotlin: the last identifier child.
    const suffix = field(callee, "suffix");
    const last = suffix ? field(suffix, "suffix") ?? namedKids(suffix).at(-1) : namedKids(callee).at(-1);
    return last && (last.type === "simple_identifier" || last.type === "identifier") ? untick(last.text) : null;
  }
  return null;
}

/** The function-like declaration a node is, with its name, the node to measure and the body. */
interface FnDecl {
  name: string;
  short: string;
  measured: Node;
  body: Node | null;
  component: boolean;
}

function modifiersOf(n: Node): Node | null {
  return namedKids(n).find((c) => c.type === "modifiers") ?? null;
}

function isPrivate(n: Node): boolean {
  const mods = modifiersOf(n);
  return !!mods && namedKids(mods).some((m) => m.type === "visibility_modifier" && /^(private|fileprivate)\b/.test(m.text));
}

function annotations(n: Node): string[] {
  const mods = modifiersOf(n);
  return mods ? namedKids(mods).filter((m) => m.type === "attribute" || m.type === "annotation").map((m) => m.text.replace(/^@/, "").replace(/\(.*$/s, "").trim()) : [];
}

/** A type's name as code calls it: `struct Room`, `extension Room`, `extension Foo.Bar` → Foo.Bar. */
function typeName(n: Node, lang: NativeLang): string {
  if (n.type === "companion_object") return text(namedKids(n).find((c) => c.type === "identifier") ?? null);
  return text(field(n, "name"));
}

/** What a Swift type conforms to, or a Kotlin class extends: `struct A: View, Equatable` → [View, Equatable]. */
function supertypes(n: Node, lang: NativeLang): string[] {
  if (lang === "swift") return namedKids(n).filter((c) => c.type === "inheritance_specifier").map((c) => text(field(c, "inherits_from") ?? namedKids(c)[0] ?? null));
  const spec = namedKids(n).find((c) => c.type === "delegation_specifiers");
  return spec ? namedKids(spec).map((d) => text(d.descendantsOfType("user_type")[0] ?? null)) : [];
}

function swiftDecl(n: Node, typeShort: string | null, isView: boolean): FnDecl | null {
  if (n.type === "function_declaration") {
    const name = untick(text(field(n, "name")));
    return name ? { name, short: name, measured: n, body: field(n, "body"), component: false } : null;
  }
  if (n.type === "init_declaration") return { name: "init", short: typeShort ?? "init", measured: n, body: field(n, "body"), component: false };
  if (n.type === "deinit_declaration") return { name: "deinit", short: "deinit", measured: n, body: field(n, "body"), component: false };
  if (n.type === "property_declaration") {
    const name = text(field(field(n, "name"), "bound_identifier"));
    if (!name) return null;
    const computed = field(n, "computed_value");
    if (computed) {
      const view = isView && name === "body" && !!typeShort;
      return { name, short: view ? typeShort! : name, measured: n, body: computed, component: view };
    }
    const value = field(n, "value");
    if (value?.type === "lambda_literal") return { name, short: name, measured: n, body: value, component: false };
  }
  return null;
}

function kotlinDecl(n: Node, typeShort: string | null): FnDecl | null {
  if (n.type === "function_declaration") {
    const nameNode = field(n, "name");
    const body = namedKids(n).find((c) => c.type === "function_body") ?? null;
    if (!nameNode || !body) return null; // abstract, interface or expect: nothing runs here
    const name = untick(nameNode.text);
    const component = /^[A-Z]/.test(name) && annotations(n).includes("Composable");
    return { name, short: name, measured: n, body, component };
  }
  if (n.type === "secondary_constructor") return { name: "constructor", short: typeShort ?? "constructor", measured: n, body: namedKids(n).find((c) => c.type === "block") ?? null, component: false };
  if (n.type === "anonymous_initializer") return { name: "init", short: typeShort ?? "init", measured: n, body: namedKids(n).find((c) => c.type === "block") ?? null, component: false };
  if (n.type === "property_declaration") {
    const decl = namedKids(n).find((c) => c.type === "variable_declaration");
    const name = text(namedKids(decl).find((c) => c.type === "identifier") ?? null);
    if (!name) return null;
    const getter = namedKids(n).find((c) => c.type === "getter");
    const getBody = getter ? namedKids(getter).find((c) => c.type === "function_body") : undefined;
    if (getBody) return { name, short: name, measured: n, body: getBody, component: false };
    const lambda = namedKids(n).find((c) => c.type === "lambda_literal");
    if (lambda) return { name, short: name, measured: n, body: lambda, component: false };
  }
  return null;
}

/** The doc comment right above a declaration: `///` lines or a `/** … *\/` block. */
function docLines(n: Node, lang: NativeLang): [number, number] | undefined {
  let prev = n.previousNamedSibling;
  if (!prev) return undefined;
  const block = lang === "swift" ? "multiline_comment" : "block_comment";
  if (prev.type === block && prev.text.startsWith("/**") && prev.endPosition.row >= n.startPosition.row - 1) return [prev.startPosition.row + 1, prev.endPosition.row + 1];
  const line = lang === "swift" ? "comment" : "line_comment";
  if (prev.type !== line || !prev.text.startsWith("///") || prev.endPosition.row !== n.startPosition.row - 1) return undefined;
  const end = prev.endPosition.row + 1;
  let first = prev;
  for (let p = prev.previousNamedSibling; p && p.type === line && p.text.startsWith("///") && p.endPosition.row === first.startPosition.row - 1; p = p.previousNamedSibling) first = p;
  return [first.startPosition.row + 1, end];
}

// ---------------------------------------------------------------- the walk

export function nativeWalk(root: Node, lang: NativeLang, functions: Fn[], fileCalls: string[], imports: string[], aliases: Map<string, string>) {
  const TYPES = lang === "swift" ? SWIFT_TYPES : KOTLIN_TYPES;
  // node, name prefix, enclosing function, enclosing type's short name, enclosing type is a SwiftUI View,
  // something enclosing is private
  const stack: [Node, string, Fn | null, string | null, boolean, boolean][] = [[root, "", null, null, false, false]];
  while (stack.length) {
    const [node, prefix, current, typeShort, isView, hidden] = stack.pop()!;
    const t = node.type;
    if (t === "import_declaration" || t === "import") {
      const q = namedKids(node).find((c) => c.type === "identifier" || c.type === "qualified_identifier");
      if (q) imports.push(q.text.replace(/\.\*$/, ""));
      // import a.b.parse as p: calls to p() are calls to parse()
      const alias = namedKids(node).find((c) => c.type === "import_alias" || (c.type === "identifier" && c.id !== q?.id));
      if (q && alias) aliases.set(text(namedKids(alias).at(-1) ?? alias), q.text.split(".").at(-1)!);
      continue;
    }
    const call = nativeCallName(node);
    if (call) (current ? current.calls : fileCalls).push(call);

    let nextPrefix = prefix;
    let nextCurrent = current;
    let nextType = typeShort;
    let nextView = isView;
    let nextHidden = hidden;
    if (TYPES.has(t)) {
      const name = typeName(node, lang);
      const supers = supertypes(node, lang);
      if (name) {
        nextPrefix = `${prefix}${name}.`;
        nextType = name.split(".").at(-1)!;
      }
      nextView = supers.some((s) => s === "View" || s === "SwiftUI.View");
      nextHidden = hidden || isPrivate(node);
    } else if (lang === "kotlin" && t === "function_declaration" && !current && !typeShort) {
      // a top-level extension function `fun Room.score()` reads as Room.score
      const nameNode = field(node, "name");
      const receiver = namedKids(node).find((c) => c.type === "user_type" && nameNode && c.endIndex <= nameNode.startIndex);
      if (receiver) nextPrefix = `${prefix}${receiver.text}.`;
    }
    const decl = lang === "swift" ? swiftDecl(node, typeShort, isView) : kotlinDecl(node, typeShort);
    if (decl) {
      const lines = docLines(decl.measured, lang);
      const inType = !!typeShort && !current;
      const fnPrefix = nextPrefix;
      const fn: Fn = {
        name: `${fnPrefix}${decl.name}`,
        short: decl.short,
        kind: decl.component ? "component" : inType ? "method" : "function",
        start: decl.measured.startPosition.row + 1,
        end: decl.measured.endPosition.row + 1,
        signature: signature(decl.measured, decl.body),
        bodyHash: bodyHash(decl.measured.text),
        implHash: bodyHash((decl.body ?? decl.measured).text),
        hasDoc: !!lines,
        docLines: lines,
        exported: !current && !hidden && !isPrivate(decl.measured),
        nested: current !== null,
        calls: [],
      };
      functions.push(fn);
      nextPrefix = `${fnPrefix}${decl.name}.`;
      nextCurrent = fn;
    }
    const children = namedKids(node);
    for (let i = children.length - 1; i >= 0; i--) stack.push([children[i], nextPrefix, nextCurrent, nextType, nextView, nextHidden]);
  }
}

// ---------------------------------------------------------------- entry points

const ANDROID_COMPONENTS = /(^|\.)(\w*Activity|Service|BroadcastReceiver|Application)$/;

/** Where execution starts: a Swift `@main` type, a Kotlin `fun main`, an Android activity's onCreate. */
export function nativeEntries(root: Node, lang: NativeLang): EntryFact[] {
  const entries: EntryFact[] = [];
  const TYPES = lang === "swift" ? SWIFT_TYPES : KOTLIN_TYPES;
  const stack: Node[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    const line = n.startPosition.row + 1;
    if (TYPES.has(n.type)) {
      const name = typeName(n, lang);
      const members = namedKids(field(n, "body") ?? namedKids(n).find((c) => c.type === "class_body") ?? null);
      const memberNamed = (want: string) => members.find((m) => (lang === "swift" ? swiftDecl(m, name, false) : kotlinDecl(m, name))?.name === want);
      if (lang === "swift" && annotations(n).includes("main")) {
        // static func main() if it has one, else the App's body (its scenes)
        const start = memberNamed("main") ? "main" : memberNamed("body") ? "body" : null;
        entries.push({ kind: "screen", label: `app ${name}`, line, ...(start ? { target: `${name}.${start}` } : {}) });
      } else if (lang === "kotlin") {
        const sup = supertypes(n, lang).find((s) => ANDROID_COMPONENTS.test(s));
        if (sup) {
          const start = ["onCreate", "onStartCommand", "onReceive"].find((m) => memberNamed(m));
          const kind = /Activity$/.test(sup) ? "screen" : "handler";
          entries.push({ kind, label: `${/Activity$/.test(sup) ? "activity" : sup.split(".").at(-1)!.toLowerCase()} ${name}`, line, ...(start ? { target: `${name}.${start}` } : {}) });
        }
      }
    } else if (lang === "kotlin" && n.type === "function_declaration" && n.parent?.type === "source_file" && text(field(n, "name")) === "main") {
      entries.push({ kind: "cli", label: "main", line, target: "main" });
    }
    for (let i = n.namedChildren.length - 1; i >= 0; i--) {
      const c = n.namedChildren[i];
      if (c) stack.push(c);
    }
  }
  entries.sort((a, b) => a.line - b.line);
  return entries;
}
