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

import type { Node } from "web-tree-sitter";
import { langFor, parseTree } from "./parse.ts";

export type Step =
  | { k: "do"; line: number; calls: string[]; stmts: number } // plain statements folded together
  | { k: "if"; line: number; cond: string; then: Step[]; else?: Step[] }
  | { k: "switch"; line: number; subject: string; cases: { label: string; body: Step[] }[] }
  | { k: "loop"; line: number; head: string; body: Step[] }
  | { k: "try"; line: number; body: Step[]; catch?: { param: string; body: Step[] }; finally?: Step[] }
  | { k: "return"; line: number; value: string; calls: string[] }
  | { k: "returnsFn"; line: number; head: string; body: Step[] } // a factory: the returned function's own flow
  | { k: "throw"; line: number; value: string; calls: string[] }
  | { k: "jump"; line: number; word: "break" | "continue" };

export interface Flow {
  name: string;
  path: string;
  start: number;
  end: number;
  steps: Step[];
}

const one = (s: string, max = 48) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
};
const kids = (n: Node | null | undefined) => (n ? n.namedChildren.filter((c): c is Node => c !== null) : []);
const field = (n: Node | null | undefined, f: string) => n?.childForFieldName(f) ?? null;
const lineOf = (n: Node) => n.startPosition.row + 1;
const strip = (s: string) => s.replace(/^\((.*)\)$/s, "$1"); // (cond) → cond

/** Calls made in an expression, in source order, including inside inline callbacks; not into named functions. */
function callsIn(n: Node | null, lang: string): string[] {
  if (!n) return [];
  const out: string[] = [];
  const walk = (x: Node) => {
    const t = x.type;
    if (t === "function_declaration" || t === "function_definition" || t === "class_declaration" || t === "class_definition" || t === "method_definition") return;
    if (t === "call_expression" || t === "call" || t === "new_expression") {
      const fn = field(x, "function") ?? field(x, "constructor");
      if (fn) {
        let name = fn.type === "member_expression" || fn.type === "attribute" ? fn.text.replace(/\s+/g, "") : fn.text;
        // a.b(x).c() → ….c: the chain's arguments are noise at this level
        if (name.includes("(")) name = `….${(field(fn, "property") ?? field(fn, "attribute"))?.text ?? name}`;
        if (name.length <= 60) out.push(name);
      }
    }
    if (t === "await_expression" && lang !== "python") {
      // `await x()` is still the call x(); nothing extra to record
    }
    for (const c of x.namedChildren) if (c) walk(c);
  };
  walk(n);
  // Inner calls first is how they run, but outer-first reads better: fetch(url(x)) → fetch, url
  return [...new Set(out)];
}

const BLOCKS = new Set(["statement_block", "block", "switch_body", "else_clause", "finally_clause"]);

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
      return;
    }
    steps.push(s);
  };
  for (const n of nodes) {
    const t = n.type;
    if (t === "if_statement") {
      push(ifStep(n, lang));
    } else if (t === "switch_statement") {
      const cases = kids(field(n, "body")).filter((c) => c.type === "switch_case" || c.type === "switch_default").map((c) => {
        const body = build(kids(c).filter((x) => x !== field(c, "value") && x.type !== "comment"), lang);
        const last = body.at(-1);
        if (last?.k === "jump" && last.word === "break") body.pop(); // the break that ends a case is noise
        return { label: c.type === "switch_default" ? "default" : one(field(c, "value")?.text ?? "", 32), body };
      });
      push({ k: "switch", line: lineOf(n), subject: one(strip(field(n, "value")?.text ?? "")), cases });
    } else if (t === "match_statement") {
      const cases = kids(field(n, "body") ?? n)
        .filter((c) => c.type === "case_clause")
        .map((c) => ({ label: one(kids(c).filter((x) => x.type === "case_pattern").map((x) => x.text).join(", ") || "_", 32), body: build(statementsOf(field(c, "consequence")), lang) }));
      push({ k: "switch", line: lineOf(n), subject: one(kids(n).find((x) => x.type !== "block" && x.type !== "case_clause")?.text ?? ""), cases });
    } else if (["for_statement", "for_in_statement", "while_statement", "do_statement"].includes(t)) {
      const body = field(n, "body");
      const head = n.text.slice(0, body ? body.startIndex - n.startIndex : 40).replace(/[:{]\s*$/, "");
      push({ k: "loop", line: lineOf(n), head: one(head), body: build(statementsOf(body), lang) });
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
      push({ k: "return", line: lineOf(n), value: one(v?.text ?? "", 40), calls: callsIn(v, lang) });
    } else if (t === "throw_statement" || t === "raise_statement") {
      const v = kids(n)[0] ?? null;
      push({ k: "throw", line: lineOf(n), value: one(v?.text ?? "", 40), calls: callsIn(v, lang) });
    } else if (t === "break_statement" || t === "continue_statement") {
      push({ k: "jump", line: lineOf(n), word: t === "break_statement" ? "break" : "continue" });
    } else if (t === "with_statement") {
      push({ k: "do", line: lineOf(n), stmts: 1, calls: callsIn(kids(n).find((x) => x.type === "with_clause") ?? null, lang) });
      for (const s of build(statementsOf(field(n, "body")), lang)) push(s);
    } else if (t === "labeled_statement") {
      for (const s of build(statementsOf(field(n, "body")), lang)) push(s);
    } else if (BLOCKS.has(t)) {
      for (const s of build(statementsOf(n), lang)) push(s);
    } else if (t !== "comment" && !t.endsWith("function_declaration") && t !== "function_definition" && t !== "class_declaration") {
      push({ k: "do", line: lineOf(n), stmts: 1, calls: callsIn(n, lang) });
    }
  }
  return steps;
}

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
      return [{ k: "if", line: lineOf(a), cond: one(strip(field(a, "condition")?.text ?? "")), then: build(statementsOf(field(a, "consequence")), lang), else: chain(i + 1) }];
    };
    return { k: "if", line: lineOf(n), cond, then, else: chain(0) };
  }
  const alt = field(n, "alternative");
  let elseSteps: Step[] | undefined;
  if (alt) {
    const inner = kids(alt)[0];
    elseSteps = inner?.type === "if_statement" ? [ifStep(inner, lang)] : build(statementsOf(inner ?? null), lang);
  }
  return { k: "if", line: lineOf(n), cond, then, else: elseSteps };
}

/** Find the function node whose span starts at `start` (1-based) and build its flow. */
export function flowOf(path: string, source: string, name: string, start: number, end: number): Flow | null {
  const lang = langFor(path);
  if (!lang) return null;
  const tree = parseTree(path, source);
  if (!tree) return null;
  try {
    let fnNode: Node | null = null;
    const visit = (n: Node) => {
      if (fnNode) return;
      const isFn = ["function_declaration", "generator_function_declaration", "method_definition", "function_definition", "arrow_function", "function_expression", "function"].includes(n.type);
      if (isFn && n.startPosition.row + 1 >= start && n.endPosition.row + 1 <= end && field(n, "body")) {
        fnNode = n;
        return;
      }
      for (const c of n.namedChildren) if (c && c.startPosition.row + 1 <= end && c.endPosition.row + 1 >= start) visit(c);
    };
    visit(tree.rootNode);
    if (!fnNode) return null;
    const body = field(fnNode, "body")!;
    const steps = BLOCKS.has(body.type)
      ? build(statementsOf(body), lang)
      : [{ k: "return", line: lineOf(body), value: one(body.text, 40), calls: callsIn(body, lang) } as Step];
    return { name, path, start, end, steps };
  } finally {
    tree.delete();
  }
}

// ---------------------------------------------------------------- rendering

/** Short inline form of a path's steps, for "→ a() → b() → return x" on one line. */
function inline(steps: Step[]): string | null {
  if (steps.length > 2 || steps.some((s) => !["do", "return", "throw", "jump"].includes(s.k))) return null;
  if (steps.length === 2 && steps[0].k === "do" && steps[0].calls.length > 2) return null;
  const parts: string[] = [];
  for (const s of steps) {
    if (s.k === "do") parts.push(...(s.calls.length ? s.calls.slice(0, 3).map((c) => `${c}()`) : ["(sets values)"]), ...(s.calls.length > 3 ? ["…"] : []));
    else if (s.k === "return") parts.push(s.value ? `return ${s.value}` : "return");
    else if (s.k === "throw") parts.push(`throw ${s.value}`);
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
    const sub = (label: string, body: Step[], isLast: boolean) => {
      const b = child + (isLast ? "└─ " : "├─ ");
      const c = child + (isLast ? "   " : "│  ");
      const short = inline(body);
      if (short !== null) out.push(`${b}${label.padEnd(22)} → ${short}`);
      else {
        out.push(`${b}${label}`);
        out.push(...renderSteps(body, c));
      }
    };
    if (s.k === "do") {
      if (s.calls.length) out.push(`${branch}${s.calls.slice(0, 4).map((c) => `${c}()`).join(" → ")}${s.calls.length > 4 ? " → …" : ""}`);
      else if (i === steps.length - 1 || steps.length === 1) out.push(`${branch}(sets values)`);
      else return; // assignments between branches: skip them, the branches are the story
    }
    else if (s.k === "return") out.push(`${branch}return ${s.value}`.trimEnd());
    else if (s.k === "throw") out.push(`${branch}throw ${s.value}`);
    else if (s.k === "jump") out.push(`${branch}${s.word}`);
    else if (s.k === "returnsFn") {
      out.push(`${branch}returns ${s.head} =>`);
      out.push(...renderSteps(s.body, child));
    } else if (s.k === "if") {
      const short = inline(s.then);
      if (!s.else && short !== null) out.push(`${branch}${("if " + s.cond).padEnd(25)} → ${short}`);
      else {
        // else-if chains read as one decision with several arms
        const arms: { label: string; body: Step[] }[] = [{ label: `if ${s.cond}`, body: s.then }];
        let e = s.else;
        while (e && e.length === 1 && e[0].k === "if") {
          arms.push({ label: `else if ${e[0].cond}`, body: e[0].then });
          e = e[0].else;
        }
        if (e) arms.push({ label: "else", body: e });
        if (arms.length === 1) {
          out.push(`${branch}if ${s.cond}`);
          out.push(...renderSteps(s.then, child));
        } else {
          out.push(`${branch}decide`);
          arms.forEach((a, j) => sub(a.label, a.body, j === arms.length - 1));
        }
      }
    } else if (s.k === "switch") {
      out.push(`${branch}switch ${s.subject}`);
      s.cases.forEach((c, j) => sub(c.label === "default" ? "default" : `case ${c.label}`, c.body, j === s.cases.length - 1));
    } else if (s.k === "loop") {
      const short = inline(s.body);
      if (short !== null) out.push(`${branch}${s.head.padEnd(25)} ↻ ${short}`);
      else {
        out.push(`${branch}${s.head} ↻`);
        out.push(...renderSteps(s.body, child));
      }
    } else if (s.k === "try") {
      const arms: { label: string; body: Step[] }[] = [{ label: "try", body: s.body }];
      if (s.catch) arms.push({ label: `catch ${s.catch.param}`.trim(), body: s.catch.body });
      if (s.finally) arms.push({ label: "finally", body: s.finally });
      out.push(`${branch}guarded`);
      arms.forEach((a, j) => sub(a.label, a.body, j === arms.length - 1));
    }
  });
  return out;
}

export function renderFlow(f: Flow): string {
  const head = `${f.name}()`;
  const where = `${f.path}:${f.start}`;
  const lines = [`${head.padEnd(Math.max(head.length + 2, 40))}${where}`];
  lines.push(...(f.steps.length ? renderSteps(f.steps) : ["└─ (empty)"]));
  return lines.join("\n");
}
