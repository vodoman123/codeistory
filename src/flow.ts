/**
 * Control flow inside a function (#30): how it runs, as branching logic, from syntax alone.
 *
 * Exact, like the rest of the facts layer: if/else, switch/match, loops, try/catch/finally, early return and
 * throw, with the calls made on each path. Conditions are shown as written; plain-language labels are an
 * inference and come from the AI layer (#37), never from here.
 *
 * The tree is built on demand from the function's file (working tree, or a blob from history), so the index
 * stays small; results are cheap to recompute and keyed by the function's body hash when cached.
 */

import { createHash } from "node:crypto";
import type { Node } from "web-tree-sitter";
import { langFor, sharedTree } from "./parse.ts";

export type Step =
  | { k: "do"; line: number; lines: number[]; calls: string[]; stmts: number } // plain statements folded together
  | { k: "if"; line: number; cond: string; calls: string[]; then: Step[]; else?: Step[] }
  | { k: "switch"; line: number; subject: string; calls: string[]; cases: { label: string; body: Step[] }[] }
  | { k: "loop"; line: number; head: string; calls: string[]; body: Step[] }
  | { k: "try"; line: number; body: Step[]; catch?: { param: string; body: Step[] }; finally?: Step[] }
  | { k: "return"; line: number; value: string; calls: string[] }
  | { k: "returnsFn"; line: number; head: string; body: Step[] } // a factory: the returned function's own flow
  | { k: "throw"; line: number; value: string; calls: string[] }
  | { k: "jump"; line: number; word: "break" | "continue" }
  | { k: "defines"; line: number; names: string[]; calls: string[] }; // local handlers: a component's onPress={…}

export interface Flow {
  name: string;
  path: string;
  start: number;
  end: number;
  steps: Step[];
  /** Names the function declares itself (parameters, locals): calls to them are callbacks, not unknown code. */
  locals: string[];
  /** Parameters' declared types (#7), by name: the type's name with wrappers removed (`Annotated[Session, …]` → Session). */
  types: Record<string, string>;
  /** A SwiftUI or Compose view: its steps are its actions first, then what it shows. */
  view?: boolean;
  /** How many actions it has (taps, appearing…): a view with none only draws. For a React component, counted too. */
  actions?: number;
}

/** The name a type annotation is about: Annotated[X, …], Optional[X], X | None, Promise<X>, readonly X → X. */
export function typeHead(t: string): string | null {
  let s = t.replace(/^\s*:\s*/, "").trim();
  for (let i = 0; i < 4; i++) {
    const m = /^(?:typing\.)?(?:Annotated|Optional|Readonly|Required|Final|Awaitable|Promise)\s*[[<]\s*(.*)$/s.exec(s);
    if (!m) break;
    s = m[1];
  }
  s = s.replace(/^readonly\s+/, "");
  const parts = s.split("|").map((x) => x.trim()).filter((x) => !/^(None|null|undefined)\b/.test(x));
  const head = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/.exec(parts[0] ?? "");
  if (!head || /^(str|int|float|bool|bytes|dict|list|tuple|set|any|Any|object|string|number|boolean|unknown|never|void|Dict|List|Tuple|Set|Callable|Function|Record|Array)$/.test(head[0])) return null;
  return head[0];
}

function typesOf(fnNode: Node): Record<string, string> {
  const out: Record<string, string> = {};
  const params = field(fnNode, "parameters") ?? field(fnNode, "parameter");
  for (const p of params ? kids(params) : []) {
    // TS: required_parameter / optional_parameter (pattern, type); Python: typed_parameter / typed_default_parameter
    const type = field(p, "type");
    if (!type) continue;
    const name = field(p, "pattern") ?? field(p, "name") ?? kids(p).find((k) => k.type === "identifier");
    if (name?.type !== "identifier") continue;
    const head = typeHead(type.text);
    if (head) out[name.text] = head;
  }
  return out;
}

const DECLARES = new Set(["variable_declarator", "required_parameter", "optional_parameter", "rest_pattern", "assignment_pattern", "shorthand_property_identifier_pattern", "catch_clause", "for_in_statement", "typed_parameter", "default_parameter", "typed_default_parameter", "assignment", "for_statement", "lambda_parameters", "parameters", "formal_parameters", "pattern_list", "list_splat_pattern", "dictionary_splat_pattern"]);

function localsOf(fnNode: Node): string[] {
  const out = new Set<string>();
  const params = field(fnNode, "parameters") ?? field(fnNode, "parameter");
  if (params) for (const id of params.descendantsOfType(["identifier", "shorthand_property_identifier_pattern"])) if (id) out.add(id.text);
  if (params?.type === "identifier") out.add(params.text);
  const body = field(fnNode, "body");
  // parameters of inline callbacks: new Promise((resolve) => …), items.map((item) => …)
  for (const inner of body ? body.descendantsOfType(["arrow_function", "function_expression", "lambda"]) : []) {
    const p = inner ? (field(inner, "parameters") ?? field(inner, "parameter")) : null;
    if (p?.type === "identifier") out.add(p.text);
    else if (p) for (const id of p.descendantsOfType(["identifier", "shorthand_property_identifier_pattern"])) if (id) out.add(id.text);
  }
  for (const n of body ? body.descendantsOfType(["variable_declarator", "assignment", "for_in_statement", "for_statement", "catch_clause"]) : []) {
    if (!n) continue;
    const target = field(n, "name") ?? field(n, "left") ?? field(n, "parameter");
    if (!target) continue;
    if (target.type === "identifier") out.add(target.text);
    else for (const id of target.descendantsOfType(["identifier", "shorthand_property_identifier_pattern"])) if (id) out.add(id.text);
  }
  return [...out];
}

/** Swift and Kotlin parameters, locals and closure parameters, with parameters' declared types. */
function nativeLocals(fnNode: Node, lang: string): { locals: string[]; types: Record<string, string> } {
  const out = new Set<string>(lang === "kotlin" ? ["it"] : ["$0", "$1", "$2", "newValue", "oldValue"]);
  const types: Record<string, string> = {};
  if (lang === "swift") {
    for (const p of fnNode.descendantsOfType(["parameter", "lambda_parameter"])) {
      if (!p) continue;
      // parameter's `name` field holds the internal name, then the type
      const names: Node[] = [];
      for (let i = 0; i < p.childCount; i++) if (p.fieldNameForChild(i) === "name" && p.child(i)) names.push(p.child(i)!);
      const id = names.find((x) => x.type === "simple_identifier");
      if (!id) continue;
      out.add(id.text);
      const ty = names.find((x) => x.id !== id.id);
      const head = ty && p.type === "parameter" && p.parent?.id === fnNode.id ? typeHead(ty.text) : null;
      if (head) types[id.text] = head;
    }
    for (const b of fnNode.descendantsOfType("pattern")) {
      const id = b ? field(b, "bound_identifier") : null;
      if (id) out.add(id.text);
    }
  } else {
    for (const p of fnNode.descendantsOfType(["parameter", "variable_declaration"])) {
      if (!p) continue;
      const id = kids(p).find((c) => c.type === "identifier");
      if (!id) continue;
      out.add(id.text);
      const ty = kids(p).find((c) => c.type === "user_type" || c.type === "nullable_type");
      const head = ty && p.type === "parameter" ? typeHead(ty.text) : null;
      if (head) types[id.text] = head;
    }
    for (const c of fnNode.descendantsOfType("catch_block")) {
      const id = c ? kids(c).find((x) => x.type === "identifier") : null;
      if (id) out.add(id.text);
    }
  }
  return { locals: [...out], types };
}

/**
 * What a React component does by itself: a handler written here (not one it was handed and passes on), or an effect.
 * None for a function that shows nothing.
 */
function reactActions(fnNode: Node): number | undefined {
  const body = bodyOf(fnNode);
  if (!body || !body.descendantsOfType(["jsx_opening_element", "jsx_self_closing_element"]).length) return undefined;
  const params = field(fnNode, "parameters") ?? field(fnNode, "parameter");
  const given = new Set(params ? params.descendantsOfType(["identifier", "shorthand_property_identifier_pattern"]).map((x) => x?.text) : []);
  let n = 0;
  for (const a of body.descendantsOfType("jsx_attribute")) {
    const [name, value] = kids(a);
    if (!name || !/^on[A-Z]/.test(name.text) || value?.type !== "jsx_expression") continue;
    const v = kids(value)[0];
    if (!v) continue;
    // onPress={onPress}, or onPress={() => { buzz(); onPress(); }}: its user says what happens, this only passes it on
    const passes = (x: string) => given.has(x.split(/[.?]/)[0]);
    if (isFnNode(v) ? !v.descendantsOfType("call_expression").some((c) => passes(field(c, "function")?.text ?? "")) : !passes(v.text)) n++;
  }
  for (const c of body.descendantsOfType("call_expression")) if (/^(React\.)?use(Layout|Focus|Insertion)?Effect$/.test(field(c, "function")?.text ?? "")) n++;
  return n;
}

const one = (s: string, max = 48) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
};
const kids = (n: Node | null | undefined) => (n ? n.namedChildren.filter((c): c is Node => c !== null) : []);
const field = (n: Node | null | undefined, f: string) => n?.childForFieldName(f) ?? null;
const lineOf = (n: Node) => n.startPosition.row + 1;
const strip = (s: string) => s.replace(/^\((.*)\)$/s, "$1"); // (cond) → cond
const isNative = (lang: string) => lang === "swift" || lang === "kotlin";

/** A function node's body, in every grammar: `body`, Kotlin's function_body child, a Swift computed property. */
function bodyOf(n: Node): Node | null {
  const b = field(n, "body") ?? field(n, "computed_value");
  if (b) return b;
  if (n.type === "property_declaration") {
    const getter = kids(n).find((c) => c.type === "getter");
    return (getter ? kids(getter).find((c) => c.type === "function_body") : null) ?? field(n, "value") ?? kids(n).find((c) => c.type === "lambda_literal") ?? null;
  }
  return kids(n).find((c) => c.type === "function_body" || c.type === "block") ?? null;
}

/** A Kotlin `fun f() = expr` body: the expression, or null when the body is a block. */
function exprBody(body: Node): Node | null {
  if (body.type !== "function_body") return null;
  const k = kids(body).filter((c) => !/comment/.test(c.type));
  return k.length === 1 && k[0].type !== "block" && k[0].type !== "statements" ? k[0] : null;
}

/** The statements a Swift or Kotlin branch, loop or clause runs: its `statements`/`block`, or a lone statement. */
function nativeBranch(n: Node | null | undefined): Node[] {
  if (!n) return [];
  return statementsOf(n);
}

/** Calls made in an expression, in source order, including inside inline callbacks; not into named functions. */
// ---------------------------------------------------------------- SwiftUI and Compose views

/**
 * While a view body's flow is built: the action closures shown as their own branches (skipped in the body's
 * calls), and the layout primitives and modifiers left out, since they say how it looks, not what it does.
 */
let viewCtx: { skip: Set<number> } | null = null;

const VIEW_PRIMITIVES = new Set([
  // SwiftUI
  "Text", "Image", "Label", "Button", "NavigationLink", "IconButton", "TextButton", "OutlinedButton", "FilledTonalButton", "VStack", "HStack", "ZStack", "LazyVStack", "LazyHStack", "LazyVGrid", "LazyHGrid", "Grid", "GridRow", "GridItem", "ScrollView", "ScrollViewReader", "List", "ForEach", "Group", "Section", "Form", "Spacer", "Divider", "Color", "LinearGradient", "RadialGradient", "AngularGradient", "Gradient", "RoundedRectangle", "Rectangle", "Circle", "Capsule", "Ellipse", "Path", "GeometryReader", "ViewThatFits", "AnyView", "EmptyView", "ProgressView", "Font", "TimelineView", "Canvas", "NavigationStack", "NavigationView", "NavigationSplitView", "TabView", "Toggle", "Picker", "TextField", "SecureField", "Slider", "Stepper", "Menu", "Link", "ShareLink", "ContentUnavailableView", "LabeledContent", "DisclosureGroup", "ControlGroup", "Material", "UnitPoint", "Animation", "withAnimation", "CGSize", "CGPoint", "CGRect", "EdgeInsets",
  // Compose
  "Box", "Column", "Row", "LaunchedEffect", "DisposableEffect", "SideEffect", "BackHandler", "BasicText", "Spacer", "Icon", "Surface", "Scaffold", "LazyColumn", "LazyRow", "LazyVerticalGrid", "items", "item", "itemsIndexed", "Card", "Modifier", "remember", "rememberSaveable", "mutableStateOf", "mutableIntStateOf", "mutableLongStateOf", "mutableFloatStateOf", "derivedStateOf", "rememberCoroutineScope", "rememberScrollState", "painterResource", "stringResource", "Arrangement", "Alignment", "RoundedCornerShape", "CircleShape", "TextStyle", "FontWeight", "PaddingValues", "Dp", "animateFloatAsState", "animateColorAsState", "AnimatedVisibility", "AnimatedContent", "Crossfade", "HorizontalDivider", "VerticalDivider", "Divider", "CircularProgressIndicator", "LinearProgressIndicator", "OutlinedTextField", "TextField", "Switch", "Checkbox", "Slider", "Canvas", "Brush", "Offset", "Size", "listOf", "setOf", "mapOf", "Text",
]);

/** A SwiftUI body (or a view-returning function) or a Compose @Composable: its flow is about what it shows and does. */
function isViewFn(fnNode: Node, lang: string): boolean {
  const head = fnNode.text.slice(0, (bodyOf(fnNode)?.startIndex ?? fnNode.startIndex + 200) - fnNode.startIndex);
  if (lang === "swift") return /\bsome\s+(View|Scene)\b|@ViewBuilder/.test(head);
  return lang === "kotlin" && /@Composable\b/.test(head);
}

const SWIFT_ACTIONS: Record<string, string> = { Button: "user taps", onTapGesture: "user taps", onLongPressGesture: "user long-presses", onAppear: "screen appears", task: "screen appears", onDisappear: "screen closes", onSubmit: "user submits", refreshable: "user pulls to refresh", onDelete: "user deletes", onMove: "user reorders", onOpenURL: "a link opens the app", onReceive: "an event arrives", onPlayPauseCommand: "user presses play/pause", onExitCommand: "user presses back", onMoveCommand: "user presses the remote" };
const KOTLIN_ACTION_ARGS: Record<string, string> = { onClick: "user taps", onLongClick: "user long-presses", onValueChange: "user changes", onCheckedChange: "user toggles", onDismissRequest: "user dismisses", onDone: "user submits", onConfirm: "user confirms" };
const KOTLIN_ACTION_CALLS: Record<string, string> = { LaunchedEffect: "screen appears", DisposableEffect: "screen appears", clickable: "user taps", BackHandler: "user presses back", combinedClickable: "user taps" };

/** The first string a view shows: Button("Start"), Button { Text("Start") }, Label("Players", …). */
function shownText(n: Node | null | undefined): string | null {
  if (!n) return null;
  for (const s of n.descendantsOfType(["line_string_literal", "string_literal"])) {
    const t = s?.text.replace(/^"|"$/g, "").trim();
    if (t && !/^[\w.-]+\.(png|jpg|svg)$|^#|^[a-z0-9]+(\.[a-z0-9]+)+$/.test(t) && !/\$\{|\\\(/.test(t)) return t.length > 32 ? t.slice(0, 31) + "…" : t;
  }
  return null;
}

// the app's own button components: PhoneButton("I'm in") { join() }, PillButton("Start") { … }
const BUTTONISH = /(Button|Chip|Pill|Link|Toggle)$/;

/** The words on a control from its arguments: its first string, or a text/label/title/onClickLabel argument. */
function argText(parts: Node[], argLabel: (a: Node) => string): string | null {
  for (const want of [["onClickLabel", "label", "text", "title"], [""]]) {
    for (const a of parts) {
      if (a.type !== "value_argument" || !want.includes(argLabel(a))) continue;
      const t = shownText(a);
      if (t) return t;
    }
  }
  return null;
}

/** Closures a view runs when the user acts (or the screen appears), each with what triggers it in words. */
function viewActions(fnNode: Node, lang: string): { node: Node; line: number; cond: string }[] {
  const out: { node: Node; line: number; cond: string }[] = [];
  const body = bodyOf(fnNode);
  if (!body) return out;
  const lambdasOf = (call: Node) => {
    const suffix = lang === "swift" ? kids(call).find((c) => c.type === "call_suffix") : call;
    return kids(suffix).flatMap((c) => (c.type === "value_arguments" ? kids(c) : [c])).flatMap((c) => (c.type === "annotated_lambda" ? kids(c).filter((x) => x.type === "lambda_literal") : [c]));
  };
  const argLabel = (a: Node) => (field(a, "name") ?? kids(a).find((c) => c.type === "value_argument_label") ?? (lang === "kotlin" && kids(a).length > 1 ? kids(a)[0] : null))?.text.replace(/[:=\s]+$/, "") ?? "";
  const argValue = (a: Node) => field(a, "value") ?? kids(a).at(-1) ?? null;
  for (const call of body.descendantsOfType("call_expression")) {
    if (!call) continue;
    let callee = kids(call)[0];
    // Kotlin's `LaunchedEffect(Unit) { … }` is a call around the call LaunchedEffect(Unit)
    const inner = callee?.type === "call_expression" ? callee : null;
    if (inner) callee = kids(inner)[0];
    const name = callee?.type === "navigation_expression" ? lastName(callee)?.text ?? "" : callee?.text ?? "";
    const parts = [...(inner ? lambdasOf(inner) : []), ...lambdasOf(call)];
    const trailing = parts.find((a) => a.type === "lambda_literal");
    if (!SWIFT_ACTIONS[name] && !KOTLIN_ACTION_CALLS[name] && BUTTONISH.test(name) && /^[A-Z]/.test(name) && !VIEW_PRIMITIVES.has(name)) {
      // a custom button component: its trailing closure (or onClick/action argument) is the tap
      const named = parts.find((a) => a.type === "value_argument" && /^(onClick|action|onTap)$/.test(argLabel(a)));
      const act = trailing ?? (named ? argValue(named) ?? undefined : undefined);
      if (act) {
        const label = argText(parts, argLabel);
        out.push({ node: act, line: lineOf(call), cond: label ? `user taps “${label}”` : "user taps" });
      }
      continue;
    }
    if (lang === "swift") {
      const what = SWIFT_ACTIONS[name];
      if (!what) continue;
      let action: Node | undefined;
      if (name === "Button") {
        const actionArg = parts.find((a) => a.type === "value_argument" && argLabel(a) === "action");
        action = actionArg ? argValue(actionArg) ?? undefined : parts.find((a) => a.type === "lambda_literal");
      } else action = parts.find((a) => a.type === "lambda_literal");
      if (!action) continue;
      const label = name === "Button" ? shownText(call) : null;
      out.push({ node: action, line: lineOf(call), cond: label ? `${what} “${label}”` : what });
    } else {
      for (const a of parts) {
        if (a.type !== "value_argument") continue;
        const what = KOTLIN_ACTION_ARGS[argLabel(a)];
        const v = argValue(a);
        if (what && v) out.push({ node: v, line: lineOf(a), cond: (() => { const l = shownText(parts.find((x) => x.type === "lambda_literal") ?? null); return l && what === "user taps" ? `${what} “${l}”` : what; })() });
      }
      const what = KOTLIN_ACTION_CALLS[name];
      const lam = parts.find((x) => x.type === "lambda_literal");
      const label = what === "user taps" ? argText(parts.filter((x) => x.type === "value_argument"), argLabel) : null;
      if (what && lam) out.push({ node: lam, line: lineOf(call), cond: label ? `${what} “${label}”` : what });
    }
  }
  // the same closure seen from a call and the call around it counts once (the outer one knows the label)
  const once = out.filter((a, i) => out.findIndex((b) => b.node.id === a.node.id) === i);
  // an action inside another action's closure is part of that one
  return once.filter((a) => !once.some((b) => b.node.id !== a.node.id && b.node.startIndex <= a.node.startIndex && b.node.endIndex >= a.node.endIndex));
}

function callsIn(n: Node | null, lang: string): string[] {
  if (!n) return [];
  const out: string[] = [];
  const walk = (x: Node) => {
    const t = x.type;
    if (viewCtx?.skip.has(x.id)) return;
    if (t === "function_declaration" || t === "function_definition" || t === "class_declaration" || t === "class_definition" || t === "method_definition" || t === "init_declaration" || t === "object_declaration") return;
    if (t === "call_expression" || t === "call" || t === "new_expression") {
      // Swift and Kotlin have no `function` field: the callee is the first child (then arguments, closures)
      const fn = field(x, "function") ?? field(x, "constructor") ?? (isNative(lang) ? kids(x)[0] ?? null : null);
      // Kotlin's `f(x) { … }` is a call around the call f(x): the inner one is the call to show
      if (fn && !(isNative(lang) && fn.type === "call_expression")) {
        let name = fn.type === "member_expression" || fn.type === "attribute" || fn.type === "navigation_expression" ? fn.text.replace(/\s+/g, "") : fn.text;
        // a.b(x).c() → ….c: the chain's arguments are noise at this level
        if (name.includes("(") || name.includes("{")) name = `….${(field(fn, "property") ?? field(fn, "attribute") ?? (fn.type === "navigation_expression" ? lastName(fn) : null))?.text ?? name}`;
        if (name.length <= 60) out.push(name);
      }
    }
    if (t === "jsx_self_closing_element" || t === "jsx_opening_element") {
      // <Cart /> runs Cart: kept apart from a call by its brackets. <div> and <Theme.Provider> aren't ours to follow
      const name = field(x, "name");
      if (name?.type === "identifier" && /^[A-Z]/.test(name.text)) out.push(`<${name.text}>`);
    }
    if (t === "await_expression" && lang !== "python") {
      // `await x()` is still the call x(); nothing extra to record
    }
    for (const c of x.namedChildren) if (c) walk(c);
  };
  walk(n);
  // Inner calls first is how they run, but outer-first reads better: fetch(url(x)) → fetch, url
  if (viewCtx) return [...new Set(out)].filter((c) => !c.startsWith("….") && !c.startsWith(".") && !c.startsWith("Modifier.") && !c.startsWith("$") && !VIEW_PRIMITIVES.has(c) && !VIEW_PRIMITIVES.has(c.split(".")[0]));
  return [...new Set(out)];
}

/** The last name in a Swift or Kotlin member chain: a.b(x).c → c. */
function lastName(nav: Node): Node | null {
  const suffix = field(nav, "suffix");
  return suffix ? field(suffix, "suffix") ?? kids(suffix).at(-1) ?? null : kids(nav).at(-1) ?? null;
}

// statements: Swift's list of statements; function_body / computed_property / lambda_literal: the body wrappers
const BLOCKS = new Set(["statement_block", "block", "switch_body", "else_clause", "finally_clause", "statements", "function_body", "computed_property", "computed_getter", "lambda_literal"]);

function statementsOf(n: Node | null): Node[] {
  if (!n) return [];
  if (BLOCKS.has(n.type)) return kids(n).filter((c) => c.type !== "comment");
  return [n];
}

function build(nodes: Node[], lang: string): Step[] {
  const steps: Step[] = [];
  const push = (s: Step) => {
    const last = steps.at(-1);
    // Consecutive plain statements fold into one "do" step: the flow is about branches, not every line.
    if (s.k === "do" && last?.k === "do") {
      for (const c of s.calls) if (!last.calls.includes(c)) last.calls.push(c);
      last.stmts += s.stmts;
      last.lines.push(...s.lines);
      return;
    }
    steps.push(s);
  };
  for (const n of nodes) {
    const t = n.type;
    if (isNative(lang)) {
      const s = nativeStep(n, lang);
      if (s === "skip") continue;
      if (s) {
        for (const x of Array.isArray(s) ? s : [s]) push(x);
        continue;
      }
    }
    if (t === "if_statement") {
      push(ifStep(n, lang));
    } else if (t === "switch_statement") {
      const cases = kids(field(n, "body")).filter((c) => c.type === "switch_case" || c.type === "switch_default").map((c) => {
        const body = build(kids(c).filter((x) => x !== field(c, "value") && x.type !== "comment"), lang);
        const last = body.at(-1);
        if (last?.k === "jump" && last.word === "break") body.pop(); // the break that ends a case is noise
        return { label: c.type === "switch_default" ? "default" : one(field(c, "value")?.text ?? "", 32), body };
      });
      push({ k: "switch", line: lineOf(n), subject: one(strip(field(n, "value")?.text ?? "")), calls: callsIn(field(n, "value"), lang), cases });
    } else if (t === "match_statement") {
      const cases = kids(field(n, "body") ?? n)
        .filter((c) => c.type === "case_clause")
        .map((c) => ({ label: one(kids(c).filter((x) => x.type === "case_pattern").map((x) => x.text).join(", ") || "_", 32), body: build(statementsOf(field(c, "consequence")), lang) }));
      const subj = kids(n).find((x) => x.type !== "block" && x.type !== "case_clause") ?? null;
      push({ k: "switch", line: lineOf(n), subject: one(subj?.text ?? ""), calls: callsIn(subj, lang), cases });
    } else if (["for_statement", "for_in_statement", "while_statement", "do_statement"].includes(t)) {
      const body = field(n, "body");
      const head = n.text.slice(0, body ? body.startIndex - n.startIndex : 40).replace(/[:{]\s*$/, "");
      const headCalls = kids(n).filter((x) => x !== body).flatMap((x) => callsIn(x, lang));
      push({ k: "loop", line: lineOf(n), head: one(head), calls: [...new Set(headCalls)], body: build(statementsOf(body), lang) });
    } else if (t === "try_statement") {
      const body = build(statementsOf(field(n, "body")), lang);
      let catchPart: { param: string; body: Step[] } | undefined;
      let fin: Step[] | undefined;
      for (const c of kids(n)) {
        if (c.type === "catch_clause") catchPart = { param: one(field(c, "parameter")?.text ?? "", 24), body: build(statementsOf(field(c, "body")), lang) };
        if (c.type === "except_clause") {
          const what = kids(c).filter((x) => x.type !== "block").map((x) => x.text).join(" ");
          const b = build(statementsOf(kids(c).find((x) => x.type === "block") ?? null), lang);
          if (!catchPart) catchPart = { param: one(what, 24), body: b };
          else catchPart.body.push(...b); // several except clauses: v0 folds them into one catch path
        }
        if (c.type === "finally_clause") fin = build(statementsOf(kids(c).find((x) => x.type === "statement_block" || x.type === "block") ?? null), lang);
      }
      push({ k: "try", line: lineOf(n), body, catch: catchPart, finally: fin });
    } else if (t === "return_statement" && isFnNode(kids(n)[0])) {
      // return async (c, next) => { … }: middleware factories, hooks, higher-order functions
      const fn = kids(n)[0]!;
      const body = field(fn, "body");
      const head = fn.text.slice(0, body ? body.startIndex - fn.startIndex : 30).replace(/\s*=>\s*$/, "").trim();
      push({ k: "returnsFn", line: lineOf(n), head: one(head, 40), body: body && BLOCKS.has(body.type) ? build(statementsOf(body), lang) : [{ k: "return", line: lineOf(fn), value: one(body?.text ?? "", 40), calls: callsIn(body, lang) }] });
    } else if (t === "return_statement") {
      const v = kids(n)[0] ?? null;
      push({ k: "return", line: lineOf(n), value: one(v?.text ?? "", 120), calls: callsIn(v, lang) });
    } else if (t === "throw_statement" || t === "raise_statement") {
      const v = kids(n)[0] ?? null;
      push({ k: "throw", line: lineOf(n), value: one(v?.text ?? "", 120), calls: callsIn(v, lang) });
    } else if (t === "break_statement" || t === "continue_statement") {
      push({ k: "jump", line: lineOf(n), word: t === "break_statement" ? "break" : "continue" });
    } else if (t === "with_statement") {
      push({ k: "do", line: lineOf(n), lines: [lineOf(n)], stmts: 1, calls: callsIn(kids(n).find((x) => x.type === "with_clause") ?? null, lang) });
      for (const s of build(statementsOf(field(n, "body")), lang)) push(s);
    } else if (t === "labeled_statement") {
      for (const s of build(statementsOf(field(n, "body")), lang)) push(s);
    } else if (BLOCKS.has(t)) {
      for (const s of build(statementsOf(n), lang)) push(s);
    } else if (definesFunctions(n)) {
      const names = definesFunctions(n)!;
      const last = steps.at(-1);
      if (last?.k === "defines") {
        last.names.push(...names);
        last.calls.push(...names);
      } else push({ k: "defines", line: lineOf(n), names, calls: [...names] });
    } else if (t === "expression_statement" && n.namedChildCount === 1 && /^(string|template_string)$/.test(n.namedChild(0)!.type)) {
      // a docstring or a bare string ("use strict"): says nothing about how the function runs
    } else if (t !== "comment" && !t.endsWith("function_declaration") && t !== "function_definition" && t !== "class_declaration" && t !== "decorated_definition") {
      push({ k: "do", line: lineOf(n), lines: lineRange(n), stmts: 1, calls: callsIn(n, lang) });
    }
  }
  return steps;
}

/**
 * One Swift or Kotlin statement as steps, or null to fall through to the shared handling (plain statements,
 * blocks), or "skip" for what says nothing about how the function runs.
 */
function nativeStep(n: Node, lang: string): Step | Step[] | null | "skip" {
  const t = n.type;
  const line = lineOf(n);
  if (t === "comment" || t === "line_comment" || t === "block_comment" || t === "multiline_comment") return "skip";
  // ---- branches
  if (t === "if_statement" || t === "if_expression") return nativeIf(n, lang);
  if (t === "guard_statement") {
    // guard c else { … }: the else body runs when c fails, and must leave
    const conds = kids(n).filter((c) => c.type !== "statements");
    const cond = n.text.slice(5, (kids(n).find((c) => c.type === "statements")?.startIndex ?? n.endIndex) - n.startIndex).replace(/\{\s*$/, "").replace(/\belse\s*$/, "").trim();
    return { k: "if", line, cond: one(`!(${cond})`), calls: conds.flatMap((c) => callsIn(c, lang)), then: build(nativeBranch(kids(n).find((c) => c.type === "statements")), lang) };
  }
  if (t === "switch_statement") {
    const subject = field(n, "expr");
    const cases = kids(n).filter((c) => c.type === "switch_entry").map((c) => {
      const pats = kids(c).filter((x) => x.type === "switch_pattern").map((x) => x.text);
      const body = build(nativeBranch(kids(c).find((x) => x.type === "statements")), lang);
      return { label: one(pats.join(", ") || "default", 32), body };
    });
    return { k: "switch", line, subject: one(subject?.text ?? ""), calls: callsIn(subject, lang), cases };
  }
  if (t === "when_expression") {
    const subject = kids(n).find((c) => c.type === "when_subject") ?? null;
    const cases = kids(n).filter((c) => c.type === "when_entry").map((c) => {
      const conds = kids(c).filter((_, i) => c.namedChildren[i] && fieldIs(c, i, "condition"));
      const body = kids(c).filter((x) => !conds.some((y) => y.id === x.id) && !/comment/.test(x.type));
      return { label: one(conds.map((x) => x.text).join(", ") || "else", 32), body: build(body.flatMap((b) => nativeBranch(b)), lang) };
    });
    return { k: "switch", line, subject: one(strip(subject?.text ?? "")), calls: callsIn(subject, lang), cases };
  }
  // ---- loops
  if (t === "for_statement" || t === "while_statement" || t === "repeat_while_statement" || t === "do_while_statement") {
    const body = kids(n).find((c) => c.type === "statements" || c.type === "block") ?? (lang === "kotlin" && t !== "do_while_statement" ? kids(n).at(-1) ?? null : null);
    const head = (body && body.startIndex > n.startIndex ? n.text.slice(0, body.startIndex - n.startIndex) : n.text.slice(0, 40)).replace(/[{]\s*$/, "");
    const headCalls = kids(n).filter((x) => x.id !== body?.id).flatMap((x) => callsIn(x, lang));
    return { k: "loop", line, head: one(head), calls: [...new Set(headCalls)], body: body ? build(nativeBranch(body), lang) : [] };
  }
  // ---- errors
  if ((t === "do_statement" && lang === "swift") || t === "try_expression" && lang === "kotlin") {
    const body = build(nativeBranch(kids(n).find((c) => c.type === "statements" || c.type === "block")), lang);
    let catchPart: { param: string; body: Step[] } | undefined;
    let fin: Step[] | undefined;
    for (const c of kids(n)) {
      if (c.type === "catch_block") {
        const inner = kids(c).find((x) => x.type === "statements" || x.type === "block") ?? null;
        const param = inner ? c.text.slice(0, inner.startIndex - c.startIndex).replace(/^catch\s*/, "").replace(/\{\s*$/, "").trim().replace(/^\((.*)\)$/s, "$1") : "";
        const b = build(nativeBranch(inner), lang);
        if (!catchPart) catchPart = { param: one(param, 24), body: b };
        else catchPart.body.push(...b); // several catch clauses fold into one catch path, as for Python
      }
      if (c.type === "finally_block") fin = build(nativeBranch(kids(c).find((x) => x.type === "block") ?? null), lang);
    }
    return { k: "try", line, body, catch: catchPart, finally: fin };
  }
  // ---- exits
  if (t === "control_transfer_statement") {
    const word = /^(return|throw|break|continue)\b/.exec(n.text)?.[1];
    const v = field(n, "result") ?? kids(n).find((c) => c.type !== "throw_keyword") ?? null;
    if (word === "break" || word === "continue") return { k: "jump", line, word };
    if (word === "throw") return { k: "throw", line, value: one(v?.text ?? "", 120), calls: callsIn(v, lang) };
    return { k: "return", line, value: one(v?.text ?? "", 120), calls: callsIn(v, lang) };
  }
  if (t === "return_expression" || t === "throw_expression") {
    const v = kids(n)[0] ?? null;
    return { k: t === "throw_expression" ? "throw" : "return", line, value: one(v?.text ?? "", 120), calls: callsIn(v, lang) };
  }
  if (t === "jump_expression" || (t === "identifier" && (n.text === "break" || n.text === "continue"))) {
    return { k: "jump", line, word: n.text.startsWith("continue") ? "continue" : "break" };
  }
  // ---- local functions and closures: a view's button actions, a local helper
  if (t === "function_declaration") {
    const name = field(n, "name")?.text;
    return name ? { k: "defines", line, names: [name], calls: [name] } : "skip";
  }
  if (t === "property_declaration") {
    const lambda = field(n, "value")?.type === "lambda_literal" || kids(n).some((c) => c.type === "lambda_literal");
    const name = field(field(n, "name"), "bound_identifier")?.text ?? kids(kids(n).find((c) => c.type === "variable_declaration")).find((c) => c.type === "identifier")?.text;
    if (lambda && name) return { k: "defines", line, names: [name], calls: [name] };
  }
  if (t === "class_declaration" || t === "object_declaration" || t === "protocol_declaration") return "skip";
  return null;
}

/** Whether the i-th named child of n sits in field `name` (Kotlin's when_entry has several conditions). */
function fieldIs(n: Node, i: number, name: string): boolean {
  const child = n.namedChildren[i];
  for (let j = 0; j < n.childCount; j++) if (n.child(j)?.id === child?.id) return n.fieldNameForChild(j) === name;
  return false;
}

/** Swift `if c { } else if … { } else { }` and Kotlin `if (c) … else …`, as an if step with its else chain. */
function nativeIf(n: Node, lang: string): Step {
  const condNodes = kids(n).filter((_, i) => fieldIs(n, i, "condition"));
  const rest = kids(n).filter((c) => !condNodes.some((y) => y.id === c.id) && !/comment/.test(c.type));
  let cond: string;
  if (lang === "swift") {
    const firstBody = rest.find((c) => c.type === "statements");
    // `if let x = f(), x > 0` has several conditions: show them as written
    cond = n.text.slice(2, (firstBody?.startIndex ?? n.endIndex) - n.startIndex).replace(/\{\s*$/, "").trim();
  } else cond = strip(condNodes.map((c) => c.text).join(", "));
  // Swift: [statements, else-keyword?, (if_statement | statements)?]. Kotlin: [consequence, alternative?].
  const branches = lang === "swift" ? rest.filter((c) => c.type !== "else") : rest;
  const [thenNode, elseNode] = branches;
  // `if (x) { … }` with an empty body has no consequence node; Kotlin's `if (c) else …` is rare enough to ignore
  const then = thenNode ? build(nativeBranch(thenNode), lang) : [];
  let elseSteps: Step[] | undefined;
  if (elseNode) elseSteps = elseNode.type === "if_statement" || elseNode.type === "if_expression" ? [nativeIf(elseNode, lang)] : build(nativeBranch(elseNode), lang);
  return { k: "if", line: lineOf(n), cond: one(cond), calls: condNodes.flatMap((c) => callsIn(c, lang)), then, else: elseSteps };
}

/** Names of functions a statement defines locally (`const onPress = () => …`, a nested `def`), or null. */
function definesFunctions(n: Node): string[] | null {
  const t = n.type;
  if (t === "function_declaration" || t === "generator_function_declaration" || t === "function_definition") {
    const name = field(n, "name")?.text;
    return name ? [name] : null;
  }
  if (t === "decorated_definition") return definesFunctions(field(n, "definition") ?? n);
  if (t === "lexical_declaration" || t === "variable_declaration") {
    const decls = kids(n).filter((d) => d.type === "variable_declarator");
    const names: string[] = [];
    for (const d of decls) {
      let v = field(d, "value");
      if (v?.type === "call_expression") v = kids(field(v, "arguments"))[0] ?? v; // useCallback(() => …)
      if (!v || !["arrow_function", "function_expression", "function"].includes(v.type)) return null;
      const name = field(d, "name");
      if (name?.type === "identifier") names.push(name.text);
    }
    return names.length ? names : null;
  }
  return null;
}

/** Every line a statement spans, so health marks on a later line of a multi-line statement still show. */
const lineRange = (n: Node) => Array.from({ length: n.endPosition.row - n.startPosition.row + 1 }, (_, i) => n.startPosition.row + 1 + i);

const isFnNode = (n: Node | undefined) => !!n && ["arrow_function", "function_expression", "function", "lambda"].includes(n.type);

function ifStep(n: Node, lang: string): Step {
  const cond = one(strip(field(n, "condition")?.text ?? ""));
  const then = build(statementsOf(field(n, "consequence")), lang);
  // TS: alternative is an else_clause holding a block or another if. Python: elif_clause siblings, then else.
  if (lang === "python") {
    const alts = kids(n).filter((c) => c.type === "elif_clause" || c.type === "else_clause");
    const chain = (i: number): Step[] | undefined => {
      const a = alts[i];
      if (!a) return undefined;
      if (a.type === "else_clause") return build(statementsOf(field(a, "body") ?? kids(a).find((x) => x.type === "block") ?? null), lang);
      return [{ k: "if", line: lineOf(a), cond: one(strip(field(a, "condition")?.text ?? "")), calls: callsIn(field(a, "condition"), lang), then: build(statementsOf(field(a, "consequence")), lang), else: chain(i + 1) }];
    };
    return { k: "if", line: lineOf(n), cond, calls: callsIn(field(n, "condition"), lang), then, else: chain(0) };
  }
  const alt = field(n, "alternative");
  let elseSteps: Step[] | undefined;
  if (alt) {
    const inner = kids(alt)[0];
    elseSteps = inner?.type === "if_statement" ? [ifStep(inner, lang)] : build(statementsOf(inner ?? null), lang);
  }
  return { k: "if", line: lineOf(n), cond, calls: callsIn(field(n, "condition"), lang), then, else: elseSteps };
}

/** Find the function node whose span starts at `start` (1-based) and build its flow. */
// Flows are a function of the source alone, and views ask for the same ones many times (the questions list, the
// readiness of every flow, edge checks): kept by the file's content and the span, a copy handed out each time.
const flowCache = new Map<string, Flow | null>();
const FLOW_CACHE_MAX = 4000;

export function flowOf(path: string, source: string, name: string, start: number, end: number): Flow | null {
  const key = `${path}\0${start}\0${end}\0${name}\0${createHash("sha1").update(source).digest("hex")}`;
  if (flowCache.has(key)) {
    const hit = flowCache.get(key)!;
    return hit && structuredClone(hit);
  }
  const f = flowOfUncached(path, source, name, start, end);
  if (flowCache.size >= FLOW_CACHE_MAX) flowCache.delete(flowCache.keys().next().value!);
  flowCache.set(key, f && structuredClone(f));
  return f;
}

function flowOfUncached(path: string, source: string, name: string, start: number, end: number): Flow | null {
  const lang = langFor(path);
  if (!lang) return null;
  const tree = sharedTree(path, source);
  if (!tree) return null;
  {
    let fnNode: Node | null = null;
    const visit = (n: Node) => {
      if (fnNode) return;
      const isFn = ["function_declaration", "generator_function_declaration", "method_definition", "function_definition", "arrow_function", "function_expression", "function", "init_declaration", "deinit_declaration", "secondary_constructor", "anonymous_initializer"].includes(n.type) || (isNative(lang) && n.type === "property_declaration");
      if (isFn && n.startPosition.row + 1 >= start && n.endPosition.row + 1 <= end && bodyOf(n)) {
        fnNode = n;
        return;
      }
      for (const c of n.namedChildren) if (c && c.startPosition.row + 1 <= end && c.endPosition.row + 1 >= start) visit(c);
    };
    visit(tree.rootNode);
    if (!fnNode) return null;
    const body = bodyOf(fnNode)!;
    const expr = exprBody(body);
    const steps = expr
      ? [{ k: "return", line: lineOf(expr), value: one(expr.text, 40), calls: callsIn(expr, lang) } as Step]
      : BLOCKS.has(body.type)
      ? build(statementsOf(body), lang)
      : [{ k: "return", line: lineOf(body), value: one(body.text, 40), calls: callsIn(body, lang) } as Step];
    if (isNative(lang) && isViewFn(fnNode, lang)) {
      // a view: what it shows (its own views and calls, without layout), then each action as a branch
      const actions = viewActions(fnNode, lang);
      viewCtx = { skip: new Set(actions.map((a) => a.node.id)) };
      try {
        const shown = expr ? [{ k: "do", line: lineOf(expr), lines: [lineOf(expr)], stmts: 1, calls: callsIn(expr, lang) } as Step] : BLOCKS.has(body.type) ? build(statementsOf(body), lang) : steps;
        const acts: Step[] = actions.map((a) => {
          const inner = a.node.type === "lambda_literal" ? build(statementsOf(a.node), lang) : [{ k: "do", line: a.line, lines: [a.line], stmts: 1, calls: [a.node.text.replace(/^self\./, "")] } as Step];
          return { k: "if", line: a.line, cond: a.cond, calls: [], then: inner.length ? inner : [{ k: "do", line: a.line, lines: [a.line], stmts: 1, calls: [] }] };
        });
        // what the user can do leads; what it draws follows
        return { name, path, start, end, steps: [...acts, ...shown.filter((x) => x.k !== "do" || x.calls.length)], view: true, actions: acts.length, ...nativeLocals(fnNode, lang) };
      } finally {
        viewCtx = null;
      }
    }
    return isNative(lang)
      ? { name, path, start, end, steps, ...nativeLocals(fnNode, lang) }
      : { name, path, start, end, steps, locals: localsOf(fnNode), types: typesOf(fnNode), actions: reactActions(fnNode) };
  }
}

/** A script's top level as a flow (bin entries, `__main__` blocks run as files). */
export function flowOfModule(path: string, source: string, name: string, start = 1, end?: number): Flow | null {
  const lang = langFor(path);
  if (!lang) return null;
  const tree = sharedTree(path, source);
  if (!tree) return null;
  {
    const last = end ?? tree.rootNode.endPosition.row + 1;
    // The statements in [start, last]: the top level of a script, or a block inside the file (a command's `case`).
    let container: Node = tree.rootNode;
    for (;;) {
      const inner = kids(container).find((c) => c.startPosition.row + 1 <= start && c.endPosition.row + 1 >= last && (c.startPosition.row + 1 !== start || c.endPosition.row + 1 !== last || /case|clause|block|body/.test(c.type)));
      if (!inner) break;
      container = inner;
    }
    let nodes = kids(container).filter((n) => n.startPosition.row + 1 >= start && n.endPosition.row + 1 <= last && !/^(import_statement|import_from_statement|comment)$/.test(n.type));
    if (/case|clause/.test(container.type)) {
      // drop the case's own label, unwrap `case "x": { … }`, and the trailing break
      nodes = nodes.filter((n) => n !== field(container, "value") && n.type !== "case_pattern" && n.type !== "string");
      nodes = nodes.flatMap((n) => (n.type === "statement_block" || n.type === "block" ? kids(n) : [n])).filter((n) => n.type !== "break_statement" && n.type !== "comment");
    }
    return { name, path, start, end: last, steps: build(nodes, lang), locals: [], types: {} };
  }
}

// ---------------------------------------------------------------- rendering

/** Hooks for end-to-end flows (e2e.ts): mark calls, and show an expanded call's own flow under its step. */
export interface RenderHooks {
  label(step: Step, call: string): string; // "parseEvent()" → "▾ parseEvent()" / "db.query() ⇢ database"
  children(step: Step, prefix: string): string[]; // lines for the flows this step expands into
  open(step: Step): boolean; // true when the step has something to show beneath it
  suffix(step: Step): string; // marks for calls inside a return, throw or condition, whose text is shown as written
  arm?(step: Step, which: number | "then" | "else"): string; // marks for one arm of a decision (#33)
  cond?(step: Step): string; // an inferred plain-language label for a decision's condition (#37)
}

let hooks: RenderHooks | null = null;
/** A call as it's written: save(), or <Cart> for a component that's shown. */
export const callName = (c: string) => (c.startsWith("<") ? c : `${c}()`);
const callText = (s: Step, c: string) => (hooks ? hooks.label(s, c) : callName(c));
const marks = (s: Step) => (hooks ? hooks.suffix(s) : "");
const armMark = (s: Step, which: number | "then" | "else") => (hooks?.arm ? hooks.arm(s, which) : "");
const condLabel = (s: Step) => (hooks?.cond ? hooks.cond(s) : "");
const CALL_CAP = () => (hooks ? 8 : 4);

/** Short inline form of a path's steps, for "→ a() → b() → return x" on one line. */
function inline(steps: Step[]): string | null {
  if (steps.length > 2 || steps.some((s) => !["do", "return", "throw", "jump"].includes(s.k))) return null; // "defines" never inlines
  if (hooks && steps.some((s) => hooks!.open(s) || hooks!.suffix(s).trim())) return null; // marked steps get their own line
  if (steps.length === 2 && steps[0].k === "do" && steps[0].calls.length > 2) return null;
  const parts: string[] = [];
  for (const s of steps) {
    if (s.k === "do") {
      parts.push(...(s.calls.length ? s.calls.slice(0, 3).map((c) => callText(s, c)) : ["(sets values)"]), ...(s.calls.length > 3 ? ["…"] : []));
      const m = marks(s);
      if (m) parts[parts.length - 1] += m;
    }
    else if (s.k === "return") parts.push((s.value ? `return ${s.value}` : "return") + marks(s));
    else if (s.k === "throw") parts.push(`throw ${s.value}` + marks(s));
    else if (s.k === "jump") parts.push(s.word);
  }
  return parts.length ? parts.join(" → ") : "(nothing)";
}

export function renderSteps(steps: Step[], prefix = ""): string[] {
  const out: string[] = [];
  steps.forEach((s, i) => {
    const lastStep = i === steps.length - 1;
    const branch = prefix + (lastStep ? "└─ " : "├─ ");
    const child = prefix + (lastStep ? "   " : "│  ");
    const before = out.length;
    renderOne(s, i, lastStep, branch, child);
    // Expanded calls hang under the line that makes them (only when that line was printed).
    if (hooks && out.length > before) out.push(...hooks.children(s, child));
  });
  return out;

  function renderOne(s: Step, i: number, lastStep: boolean, branch: string, child: string) {
    const sub = (label: string, body: Step[], isLast: boolean, mark = "") => {
      const b = child + (isLast ? "└─ " : "├─ ");
      const c = child + (isLast ? "   " : "│  ");
      const short = inline(body);
      if (short !== null) out.push(`${b}${label.padEnd(22)} → ${short}${mark}`);
      else {
        out.push(`${b}${label}${mark}`);
        out.push(...renderSteps(body, c));
      }
    };
    if (s.k === "do") {
      if (s.calls.length) out.push(`${branch}${s.calls.slice(0, CALL_CAP()).map((c) => callText(s, c)).join(" → ")}${s.calls.length > CALL_CAP() ? " → …" : ""}` + marks(s));
      else if (i === steps.length - 1 || steps.length === 1) out.push(`${branch}(sets values)` + marks(s));
      else if (marks(s).trim()) out.push(`${branch}(sets values)` + marks(s)); // kept when it carries a health mark
      else return; // assignments between branches: skip them, the branches are the story
    }
    else if (s.k === "return") out.push(`${branch}return ${s.value}`.trimEnd() + marks(s));
    else if (s.k === "throw") out.push(`${branch}throw ${s.value}` + marks(s));
    else if (s.k === "jump") out.push(`${branch}${s.word}`);
    else if (s.k === "defines") out.push(`${branch}defines ${s.names.slice(0, CALL_CAP()).map((c) => callText(s, c)).join(", ")}${s.names.length > CALL_CAP() ? ", …" : ""}`);
    else if (s.k === "returnsFn") {
      out.push(`${branch}returns ${s.head} =>`);
      out.push(...renderSteps(s.body, child));
    } else if (s.k === "if") {
      const short = inline(s.then);
      if (!s.else && short !== null) out.push(`${branch}${("if " + s.cond).padEnd(25)} → ${short}` + condLabel(s) + marks(s) + armMark(s, "then"));
      else {
        // else-if chains read as one decision with several arms; each arm remembers which `if` it came from
        const arms: { label: string; body: Step[]; src: Step; side: "then" | "else" }[] = [{ label: `if ${s.cond}`, body: s.then, src: s, side: "then" }];
        let e = s.else;
        let last: Step = s;
        while (e && e.length === 1 && e[0].k === "if") {
          arms.push({ label: `else if ${e[0].cond}`, body: e[0].then, src: e[0], side: "then" });
          last = e[0];
          e = e[0].else;
        }
        if (e) arms.push({ label: "else", body: e, src: last, side: "else" });
        if (arms.length === 1) {
          out.push(`${branch}if ${s.cond}` + condLabel(s) + marks(s) + armMark(s, "then"));
          out.push(...renderSteps(s.then, child));
        } else {
          out.push(`${branch}decide` + marks(s));
          arms.forEach((a, j) => sub(a.label, a.body, j === arms.length - 1, (a.side === "then" ? condLabel(a.src) : "") + (a.src !== s ? marks(a.src) : "") + armMark(a.src, a.side)));
        }
      }
    } else if (s.k === "switch") {
      out.push(`${branch}switch ${s.subject}` + condLabel(s) + marks(s));
      s.cases.forEach((c, j) => sub(c.label === "default" ? "default" : `case ${c.label}`, c.body, j === s.cases.length - 1, armMark(s, j)));
    } else if (s.k === "loop") {
      const short = inline(s.body);
      if (short !== null) out.push(`${branch}${s.head.padEnd(25)} ↻ ${short}` + marks(s));
      else {
        out.push(`${branch}${s.head} ↻` + marks(s));
        out.push(...renderSteps(s.body, child));
      }
    } else if (s.k === "try") {
      const arms: { label: string; body: Step[] }[] = [{ label: "try", body: s.body }];
      if (s.catch) arms.push({ label: `catch ${s.catch.param}`.trim(), body: s.catch.body });
      if (s.finally) arms.push({ label: "finally", body: s.finally });
      out.push(`${branch}guarded`);
      arms.forEach((a, j) => sub(a.label, a.body, j === arms.length - 1));
    }
  }
}

/** Render with hooks (end-to-end flows). */
export function renderWith(h: RenderHooks, steps: Step[], prefix = ""): string[] {
  const saved = hooks;
  hooks = h;
  try {
    return renderSteps(steps, prefix);
  } finally {
    hooks = saved;
  }
}

export function renderFlow(f: Flow): string {
  const head = `${f.name}()`;
  const where = `${f.path}:${f.start}`;
  const lines = [`${head.padEnd(Math.max(head.length + 2, 40))}${where}`];
  lines.push(...(f.steps.length ? renderSteps(f.steps) : ["└─ (empty)"]));
  return lines.join("\n");
}

/** The decisions in a flow (if / else-if / switch), for branch labels (#37). */
/** The non-decision steps a flowchart shows as boxes, for plain-English labels (inference kind "step"). */
export function actionsOf(steps: Step[]): { line: number; condition: string }[] {
  const out: { line: number; condition: string }[] = [];
  const walk = (ss: Step[]) => {
    for (const s of ss) {
      if (s.k === "do") out.push({ line: s.line, condition: s.calls.length ? `calls ${s.calls.slice(0, 4).join(", ")}` : `${s.stmts} statement${s.stmts === 1 ? "" : "s"}` });
      if (s.k === "return") out.push({ line: s.line, condition: `return ${s.value}` });
      if (s.k === "throw") out.push({ line: s.line, condition: `throw ${s.value}` });
      if (s.k === "loop") out.push({ line: s.line, condition: `loop ${s.head}` });
      const bodies = s.k === "if" ? [s.then, s.else ?? []] : s.k === "switch" ? s.cases.map((c) => c.body) : s.k === "loop" || s.k === "returnsFn" ? [s.body] : s.k === "try" ? [s.body, s.catch?.body ?? [], s.finally ?? []] : [];
      for (const b of bodies) walk(b);
    }
  };
  walk(steps);
  return out;
}

export function decisionsOf(steps: Step[]): { line: number; condition: string }[] {
  const out: { line: number; condition: string }[] = [];
  const walk = (ss: Step[]) => {
    for (const s of ss) {
      if (s.k === "if") out.push({ line: s.line, condition: s.cond });
      if (s.k === "switch") out.push({ line: s.line, condition: `switch ${s.subject}` });
      const bodies = s.k === "if" ? [s.then, s.else ?? []] : s.k === "switch" ? s.cases.map((c) => c.body) : s.k === "loop" || s.k === "returnsFn" ? [s.body] : s.k === "try" ? [s.body, s.catch?.body ?? [], s.finally ?? []] : [];
      for (const b of bodies) walk(b);
    }
  };
  walk(steps);
  return out;
}
