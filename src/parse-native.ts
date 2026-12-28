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
export function supertypes(n: Node, lang: NativeLang): string[] {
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

// Apple's own modules: a type from one of these is never a shared Kotlin framework's
const APPLE_MODULES = new Set(["Foundation", "SwiftUI", "UIKit", "AppKit", "Combine", "Observation", "XCTest", "AVFoundation", "AVKit", "StoreKit", "CoreData", "CoreGraphics", "CoreImage", "CoreLocation", "MapKit", "WebKit", "Network", "os", "OSLog", "GameKit", "GroupActivities", "MultipeerConnectivity", "UserNotifications", "AuthenticationServices", "SafariServices", "Photos", "PhotosUI", "PassKit", "CryptoKit", "Security", "Charts", "WidgetKit", "ActivityKit", "AppIntents", "Swift", "Dispatch", "Darwin", "QuartzCore", "MediaPlayer", "CoreImage", "Accessibility", "TVUIKit", "TVServices", "CoreHaptics", "Metal", "SpriteKit", "SceneKit", "RealityKit", "ARKit", "Vision", "NaturalLanguage", "Speech", "CoreML", "CoreMotion", "HealthKit", "EventKit", "Contacts", "CloudKit", "BackgroundTasks", "LocalAuthentication", "UniformTypeIdentifiers", "CoreTransferable"]);

/**
 * Values in a Swift file whose declared type comes from an imported framework that isn't Apple's (a Kotlin
 * Multiplatform module's framework): `let engine = Engine.PlayerStore(…)`, `var saved:
 * Engine.PlayerStore`. A name declared with two different types in the file is left out.
 */
function bridgedTypes(root: Node, source: string): Map<string, string> {
  const mods = new Set(namedKids(root).filter((c) => c.type === "import_declaration").map((c) => text(namedKids(c)[0] ?? null).split(".")[0]).filter((m) => m && !APPLE_MODULES.has(m)));
  const out = new Map<string, string | null>();
  if (!mods.size) return new Map();
  const add = (name: string, type: string) => out.set(name, out.has(name) && out.get(name) !== type ? null : type);
  const re = new RegExp(`\\b(?:let|var)\\s+(\\w+)\\s*(?::\\s*(${[...mods].join("|")})\\.(\\w+)\\??|=\\s*(${[...mods].join("|")})\\.([A-Z]\\w*)\\s*\\()`, "g");
  for (const m of source.matchAll(re)) add(m[1], m[2] ? `${m[2]}.${m[3]}` : `${m[4]}.${m[5]}`);
  return new Map([...out].filter((e): e is [string, string] => e[1] !== null));
}

export function nativeWalk(root: Node, lang: NativeLang, functions: Fn[], fileCalls: string[], imports: string[], aliases: Map<string, string>) {
  // calls through a value of a shared framework's type: kmp:Framework.Type.method, resolved to Kotlin by links.ts
  const bridged = lang === "swift" ? bridgedTypes(root, root.text) : new Map<string, string>();
  const TYPES = lang === "swift" ? SWIFT_TYPES : KOTLIN_TYPES;
  // node, name prefix, enclosing function, enclosing type's short name, enclosing type is a SwiftUI View,
  // something enclosing is private
  const stack: [Node, string, Fn | null, string | null, boolean, boolean][] = [[root, "", null, null, false, false]];
  const refs = new Map<Fn, Set<string>>();
  const first = functions.length;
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
    if (call && bridged.size && node.type === "call_expression") {
      const callee = namedKids(node)[0];
      const target = callee?.type === "navigation_expression" ? field(callee, "target") : null;
      const recv = target?.type === "simple_identifier" ? target.text : target?.type === "navigation_expression" && field(target, "target")?.type === "self_expression" ? text(field(field(target, "suffix"), "suffix")) : "";
      const type = recv ? bridged.get(recv) : undefined;
      if (type) (current ? current.calls : fileCalls).push(`kmp:${type}.${call}`);
    }
    // SwiftUI reads its parts as properties, without parentheses: `VStack { header; joinCard }`. A bare name that
    // is a computed property of the same type is a call to it (resolved after the walk, when members are known).
    if (current && lang === "swift" && node.type === "simple_identifier" && bareRead(node)) {
      const set = refs.get(current) ?? new Set<string>();
      set.add(node.text);
      refs.set(current, set);
    }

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
  if (refs.size) {
    // members per type: "RoomScreen." → { joinCard, header, … } (computed properties take no arguments)
    const props = new Set(functions.slice(first).filter((f) => !f.nested && /\bvar\b/.test(f.signature)).map((f) => f.name));
    for (const [fn, names] of refs) {
      const owner = fn.name.slice(0, fn.name.lastIndexOf(".") + 1);
      if (!owner) continue;
      for (const n of names) if (props.has(owner + n) && owner + n !== fn.name && !fn.calls.includes(n)) fn.calls.push(n);
    }
  }
}

/** A name read as a value on its own: not a call, a member after a dot, a label, a declaration or an assignment. */
function bareRead(n: Node): boolean {
  const p = n.parent;
  if (!p) return false;
  if (p.type === "call_expression" && p.namedChildren[0]?.id === n.id) return false; // a call: recorded already
  if (/navigation_suffix|value_argument_label|pattern|parameter|type_identifier|user_type|enum_entry|directly_assignable|function_declaration|property_declaration|import|key_path|lambda_parameter/.test(p.type)) return false;
  if (p.type === "navigation_expression" && p.namedChildren[0]?.id !== n.id) return false;
  return true;
}

// ---------------------------------------------------------------- entry points

// Where a SwiftUI view or a Compose screen is put on screen: as the app's window, a sheet, a navigation
// destination, a route. A view built there is a screen; one built inside another view's layout is a part.
const SWIFT_PRESENTERS = new Set(["WindowGroup", "sheet", "fullScreenCover", "popover", "navigationDestination", "NavigationLink", "inspector"]);
const KOTLIN_PRESENTERS = new Set(["setContent", "composable", "dialog", "Dialog", "ModalBottomSheet", "AlertDialog"]);
const SCREENISH = /(Screen|Page|Sheet)$/; // not View: nearly every SwiftUI view ends in View
// what a switch over navigation state switches on: session.step, path.last, route, selectedTab
const NAV_STATE = /\b(route|step|screen|page|path|stage|tab|destination|phase|flow|mode)s?\b/i;

/** The view a statement builds: `Shop(from: "x").padding().onAppear { … }` → Shop. Lowercase calls aren't views. */
function viewBuilt(n: Node | null | undefined, lang: NativeLang): { name: string; line: number; prop?: boolean } | null {
  for (let x = n; x; ) {
    if (x.type === "try_expression" || x.type === "await_expression" || x.type === "parenthesized_expression") {
      x = field(x, "expr") ?? namedKids(x).at(-1) ?? null;
      continue;
    }
    if (x.type === "simple_identifier" && lang === "swift" && /^[a-z]/.test(x.text)) return { name: x.text, line: x.startPosition.row + 1, prop: true };
    if (x.type !== "call_expression") return null;
    const callee = namedKids(x)[0];
    if (!callee) return null;
    if (callee.type === "simple_identifier" || callee.type === "identifier") {
      return /^[A-Z]/.test(callee.text) ? { name: untick(callee.text), line: x.startPosition.row + 1 } : null;
    }
    // `root.environment(store)`: a view property of the same type, followed by the caller
    if (callee.type === "navigation_expression" && lang === "swift" && field(callee, "target")?.type === "simple_identifier") {
      const t = field(callee, "target")!;
      if (/^[a-z]/.test(t.text)) return { name: t.text, line: t.startPosition.row + 1, prop: true };
    }
    // a modifier chain (Swift) or a trailing-lambda call (Kotlin): the view is underneath
    if (callee.type === "navigation_expression") x = lang === "swift" ? field(callee, "target") : null;
    else if (callee.type === "call_expression") x = callee;
    else return null;
  }
  return null;
}

/** Top-level statements of a closure, a block or a branch. */
function bodyStatements(n: Node | null | undefined): Node[] {
  if (!n) return [];
  if (n.type === "annotated_lambda") return bodyStatements(namedKids(n).find((c) => c.type === "lambda_literal"));
  if (n.type === "lambda_literal" || n.type === "block" || n.type === "control_structure_body") {
    const st = namedKids(n).find((c) => c.type === "statements");
    return st ? namedKids(st) : namedKids(n).filter((c) => c.type !== "lambda_parameters" && c.type !== "lambda_function_type" && !/comment/.test(c.type));
  }
  if (n.type === "statements") return namedKids(n);
  return [n];
}

/** Views a node presents as screens: closures of presenters, the cases of a switch/when, if-branches of screen-like views. */
function presented(n: Node, lang: NativeLang): { name: string; line: number; route?: string }[] {
  const out: { name: string; line: number; route?: string }[] = [];
  const take = (stmts: Node[], route?: string, screenish = false, depth = 0) => {
    for (const s of stmts) {
      const v = viewBuilt(s, lang);
      if (v?.prop) {
        // the property's own views (one step, same file): `var root: some View { HomeView() }`
        if (depth > 0) continue;
        let root: Node = n;
        while (root.parent) root = root.parent;
        const decl = root.descendantsOfType("property_declaration").find((d) => d && text(field(field(d, "name"), "bound_identifier")) === v.name && field(d, "computed_value"));
        const comp = decl ? field(decl, "computed_value") : null;
        const st = comp ? namedKids(comp).find((c) => c.type === "statements") : null;
        if (st) take(allStatements(st), route, screenish, depth + 1);
        continue;
      }
      if (v && (!screenish || SCREENISH.test(v.name))) out.push(route ? { ...v, route } : v);
    }
  };
  if (n.type === "call_expression") {
    let callee = namedKids(n)[0];
    // Kotlin's `composable("home") { … }` is a call around the call composable("home")
    const inner = lang === "kotlin" && callee?.type === "call_expression" ? callee : null;
    if (inner) callee = namedKids(inner)[0];
    const name = callee?.type === "navigation_expression" ? text(lastSuffix(callee)) : text(callee);
    if (!(lang === "swift" ? SWIFT_PRESENTERS : KOTLIN_PRESENTERS).has(name)) return out;
    const suffix = lang === "swift" ? namedKids(n).find((c) => c.type === "call_suffix") : n;
    const argsOf = (x: Node | null | undefined) => namedKids(x).flatMap((c) => (c.type === "value_arguments" ? namedKids(c) : c.type === "call_expression" ? [] : [c]));
    const args = [...(inner ? argsOf(inner) : []), ...argsOf(suffix)];
    for (const a of args) {
      // a NavigationLink's closure is its label; only its destination: is a screen
      if ((a.type === "lambda_literal" || a.type === "annotated_lambda") && name !== "NavigationLink") take(bodyStatements(a), name === "composable" ? routeOf(args) : undefined);
      else if (a.type === "value_argument") {
        const label = text(field(a, "name") ?? namedKids(a).find((c) => c.type === "value_argument_label") ?? null).replace(/:$/, "");
        const value = field(a, "value") ?? namedKids(a).at(-1);
        if (label === "destination" || label === "content") take(value?.type === "lambda_literal" ? bodyStatements(value) : [value!]);
      }
    }
  } else if (n.type === "switch_entry") {
    // a switch over navigation state picks screens; a switch over a model's kind picks parts of one
    const nav = NAV_STATE.test(text(field(n.parent, "expr")));
    take(bodyStatements(namedKids(n).find((c) => c.type === "statements")), undefined, !nav);
  } else if (n.type === "when_entry") {
    const conds = new Set(namedKids(n).filter((_, i) => n.fieldNameForChild(n.children.findIndex((c) => c?.id === n.namedChildren[i]?.id)) === "condition").map((c) => c.id));
    const subject = namedKids(n.parent).find((c) => c.type === "when_subject");
    // `when (step)`, or a subject-less `when { session.step == PLAYING -> … }`
    const nav = NAV_STATE.test(subject ? subject.text : namedKids(n.parent).filter((e) => e.type === "when_entry").map((e) => namedKids(e).filter((c) => c.id !== namedKids(e).at(-1)?.id).map((c) => c.text).join(" ")).join(" "));
    for (const b of namedKids(n).filter((c) => !conds.has(c.id))) take(bodyStatements(b), undefined, !nav);
  } else {
    // if/else: only views named like screens (an if around a spinner isn't navigation)
    for (const b of namedKids(n).filter((c) => c.type === "statements" || c.type === "block" || c.type === "control_structure_body" || c.type === "call_expression")) take(bodyStatements(b), undefined, true);
  }
  return out;
}

/** Statements, looking inside #if / #else blocks (both branches are real: one per platform). */
function allStatements(st: Node): Node[] {
  const out: Node[] = [];
  for (const c of namedKids(st)) {
    if (/directive|compilation_condition/.test(c.type)) out.push(...namedKids(c).flatMap((k) => (k.type === "statements" ? allStatements(k) : /directive/.test(k.type) ? [] : [k])));
    else out.push(c);
  }
  return out;
}

function lastSuffix(nav: Node): Node | null {
  const s = field(nav, "suffix");
  return s ? field(s, "suffix") ?? namedKids(s).at(-1) ?? null : namedKids(nav).at(-1) ?? null;
}

function routeOf(args: Node[]): string | undefined {
  const first = args.find((a) => a.type === "value_argument");
  const lit = first ? first.descendantsOfType("string_literal")[0] : null;
  return lit ? lit.text.replace(/^"|"$/g, "") : undefined;
}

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
    } else if (n.type === "call_expression" || n.type === "switch_entry" || n.type === "when_entry" || n.type === "if_statement" || n.type === "if_expression") {
      for (const p of presented(n, lang)) entries.push({ kind: "screen", label: `screen ${p.name}`, line: p.line, present: p.name, ...(p.route ? { route: p.route } : {}) });
    }
    if (lang === "kotlin" && n.type === "function_declaration" && n.parent?.type === "source_file" && text(field(n, "name")) === "main") {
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
