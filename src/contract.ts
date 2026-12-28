/**
 * What an endpoint answers and takes, read from its code: every place its handler answers, with the status and the
 * type of what's sent, following calls into the repo's own functions. Types come from TypeScript, which reads plain
 * JavaScript too. None of the app's code runs, and none of its packages are loaded.
 *
 * It's a reading, not a proof. What it can't follow is said to be unread, never left out: a type of `any`, a status
 * worked out at run time, an answer sent by a package.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { API, SymbolFlags, TypeFlags, type Checker, type Project, type Symbol as TsSymbol, type Type } from "typescript/unstable/sync";
import { SyntaxKind, type Node, type SourceFile } from "typescript/unstable/ast";
import { oneOf } from "./openapi.ts";

export interface Field {
  type: string; // in words; "?" when it isn't read
  optional: boolean;
  decl?: string; // where the field is written, to find who reads it
}
/** By path: "" is the whole answer, "rooms[].id" a field in a list. */
export type Fields = Record<string, Field>;
export interface Answer {
  status: string; // "?" when it's worked out at run time
  fields: Fields;
  says: string[]; // the words of an error
  unread?: number; // refusals whose words couldn't be read: each is one more reason for this answer
}
export interface Taken {
  from: "body" | "address" | "header";
  name: string;
  type: string;
  needed: boolean | null; // null: can't tell
}
export interface Contract {
  answers: Answer[];
  takes: Record<string, Taken>;
  files: string[]; // the code that was read for it
}

/** A repo's files as TypeScript sees them: on disk, or as they were at a commit (`old`: a checkout of it). */
export interface Side {
  repo: string;
  old: string | null;
  gone: Set<string>; // files that aren't there on this side, though they're on disk
  sources: string[]; // JavaScript and TypeScript, without tests
}

const CONFIG = ".cis-api.json";
const isDir = (p: string) => existsSync(p) && statSync(p).isDirectory();

export class Reader {
  private api: API;
  private projects = new Map<string, Project | null>(); // by config folder
  private groups = new Map<string, string[]>();
  private side: Side;

  constructor(side: Side) {
    this.side = side;
    const { repo, old, gone } = side;
    // the same paths on both sides, so packages and links between packages resolve the same way
    const inRepo = (p: string) => (p.startsWith(repo + "/") && !p.includes("/node_modules/") && !p.endsWith("/node_modules") ? p.slice(repo.length + 1) : null);
    for (const f of side.sources) {
      const dir = this.configDir(f);
      this.groups.set(dir, [...(this.groups.get(dir) ?? []), f]);
    }
    const mine = (p: string) => (p.endsWith("/" + CONFIG) ? this.configFor(p.slice(repo.length + 1).replace(/\/?\.cis-api\.json$/, "")) : null);
    this.api = new API({
      cwd: repo,
      fs: {
        readFile: (p) => {
          const c = mine(p);
          if (c !== null) return c;
          const rel = inRepo(p);
          if (!old || rel === null) return undefined;
          const at = join(old, rel);
          if (existsSync(at)) return readFileSync(at, "utf8");
          return gone.has(rel) ? null : undefined;
        },
        fileExists: (p) => {
          if (p.endsWith("/" + CONFIG)) return true;
          const rel = inRepo(p);
          if (!old || rel === null) return undefined;
          return gone.has(rel) ? false : (existsSync(join(old, rel)) && !isDir(join(old, rel))) || undefined;
        },
        directoryExists: (p) => {
          const rel = inRepo(p);
          return old && rel !== null && isDir(join(old, rel)) ? true : undefined;
        },
        realpath: (p) => {
          const rel = inRepo(p);
          return old && rel !== null && existsSync(join(old, rel)) ? p : undefined;
        },
      },
    });
  }
  close() {
    this.api.close();
  }

  private has(rel: string): boolean {
    const { repo, old } = this.side;
    return existsSync(join(old ?? repo, rel));
  }
  /** The folder of the nearest tsconfig.json or jsconfig.json: its rules are the ones the file is checked by. */
  private configDir(file: string): string {
    for (let d = dirname(file); ; d = dirname(d)) {
      const at = d === "." ? "" : d;
      if (this.has(join(at, "tsconfig.json")) || this.has(join(at, "jsconfig.json"))) return at;
      if (!at) return "";
    }
  }
  private configFor(dir: string): string {
    const own = ["tsconfig.json", "jsconfig.json"].find((f) => this.has(join(dir, f)));
    return JSON.stringify({
      ...(own ? { extends: `./${own}` } : {}),
      compilerOptions: {
        ...(own ? {} : { module: "preserve", moduleResolution: "bundler", target: "esnext", jsx: "preserve" }),
        allowJs: true,
        checkJs: false,
        noEmit: true,
        strict: true,
        skipLibCheck: true,
        composite: false,
        incremental: false,
      },
      include: [],
      references: [],
      files: (this.groups.get(dir) ?? []).map((f) => `./${relative(dir || ".", f)}`),
    });
  }
  private project(dir: string): Project | null {
    if (!this.projects.has(dir)) {
      const cfg = join(this.side.repo, dir, CONFIG);
      const snap = this.api.updateSnapshot({ openProjects: [cfg] });
      this.projects.set(dir, snap.getProject(cfg) ?? null);
    }
    return this.projects.get(dir)!;
  }
  private open(file: string): { p: Project; sf: SourceFile } | null {
    const p = this.project(this.configDir(file));
    const sf = p?.program.getSourceFile(join(this.side.repo, file));
    return p && sf ? { p, sf } : null;
  }

  /** What the handler registered for this endpoint does; null when its code can't be found. */
  read(e: { path: string; line: number; verb: string; route: string; byFile: boolean }): Contract | null {
    const o = this.open(e.path);
    if (!o) return null;
    const handlers = e.byFile ? exported(o.sf, e.verb) : registered(o.sf, e);
    if (!handlers.length) return null;
    const w = new Walk(o.p, this.side.repo);
    handlers.forEach((h) => w.handler(h));
    return w.contract();
  }

  /** Where the source reads the fields written at these places: `decl` → the lines that read it. */
  readersOf(fields: { name: string; decl: string }[], skip: Set<string>): Map<string, { path: string; line: number }[]> {
    const out = new Map<string, { path: string; line: number }[]>();
    if (!fields.length) return out;
    const names = new Map<string, string[]>();
    for (const f of fields) names.set(f.name, [...(names.get(f.name) ?? []), f.decl]);
    const rx = new RegExp(`\\b(${[...names.keys()].filter((n) => /^\w+$/.test(n)).join("|") || "$^"})\\b`);
    for (const file of this.side.sources) {
      if (skip.has(file)) continue;
      let text = "";
      try {
        text = readFileSync(join(this.side.old ?? this.side.repo, file), "utf8");
      } catch {}
      if (!rx.test(text)) continue;
      const o = this.open(file);
      if (!o) continue;
      const visit = (n: Node): void => {
        const at = n.kind === SyntaxKind.PropertyAccessExpression ? (n as any).name : n.kind === SyntaxKind.BindingElement ? ((n as any).propertyName ?? (n as any).name) : null;
        const decls = at && names.get(at.text);
        if (decls) {
          for (const d of declsOf(readSymbol(o.p.checker, n, at))) {
            if (!decls.includes(d)) continue;
            const line = lineOf(o.sf, at);
            const got = out.get(d) ?? [];
            if (!got.some((x) => x.path === file && x.line === line)) got.push({ path: file, line });
            out.set(d, got);
          }
        }
        n.forEachChild(visit);
      };
      visit(o.sf);
    }
    return out;
  }
}

const lineOf = (sf: SourceFile, n: Node) => sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
const declsOf = (s: TsSymbol | undefined) => (s?.declarations ?? []).map((d) => `${d.path}#${d.index}`);
function readSymbol(ck: Checker, n: Node, name: Node): TsSymbol | undefined {
  if (n.kind !== SyntaxKind.BindingElement) return ck.getSymbolAtLocation(name);
  // const { capacity } = room: the name is a new variable, so ask the thing it's taken from
  const t = ck.getTypeAtLocation((n as any).parent);
  return t && ck.getPropertyOfType(t, (name as any).text);
}

const text = (n: Node | undefined): string => n?.getText() ?? "";
const kindOf = (n: Node | undefined) => n?.kind;
const isFn = (n: Node | undefined) => !!n && [SyntaxKind.ArrowFunction, SyntaxKind.FunctionExpression, SyntaxKind.FunctionDeclaration, SyntaxKind.MethodDeclaration].includes(n.kind);
const isString = (n: Node | undefined) => kindOf(n) === SyntaxKind.StringLiteral || kindOf(n) === SyntaxKind.NoSubstitutionTemplateLiteral;
/** Through parentheses, `await`, `as T` and `!`. */
function bare(n: any): any {
  while (n && [SyntaxKind.ParenthesizedExpression, SyntaxKind.AwaitExpression, SyntaxKind.AsExpression, SyntaxKind.NonNullExpression, SyntaxKind.SatisfiesExpression].includes(n.kind)) n = n.expression;
  return n;
}

/** What a function gives back, without looking inside the functions written in it. */
function returned(fn: any): Node[] {
  if (kindOf(fn.body) !== SyntaxKind.Block) return fn.body ? [fn.body] : [];
  const out: Node[] = [];
  const visit = (n: any): void => {
    if (isFn(n)) return;
    if (n.kind === SyntaxKind.ReturnStatement && n.expression) out.push(n.expression);
    n.forEachChild(visit);
  };
  visit(fn.body);
  return out;
}

/** GET in a route file, or the default export of an API page. */
function exported(sf: SourceFile, verb: string): Node[] {
  const out: Node[] = [];
  for (const s of sf.statements as Iterable<any>) {
    const mods = text(s).slice(0, 40);
    if (s.kind === SyntaxKind.FunctionDeclaration && (s.name?.text === verb || (verb === "ANY" && /^export\s+default/.test(mods)))) out.push(s);
    else if (s.kind === SyntaxKind.VariableStatement) for (const d of s.declarationList.declarations) if (d.name.text === verb && d.initializer) out.push(d.initializer);
    if (s.kind === SyntaxKind.ExportAssignment && verb === "ANY") out.push(s.expression);
  }
  return out;
}
/** What `app.get("/x", …)` was given, found by its method and path, nearest to where the index saw it. */
function registered(sf: SourceFile, e: { line: number; verb: string; route: string }): Node[] {
  let best: { far: number; args: Node[] } | null = null;
  const verbs = e.verb === "ANY" || e.verb === "ALL" ? ["all", "any"] : e.verb === "DELETE" ? ["delete", "del"] : [e.verb.toLowerCase()];
  const visit = (n: any): void => {
    if (n.kind === SyntaxKind.CallExpression && n.expression.kind === SyntaxKind.PropertyAccessExpression && verbs.includes(n.expression.name.text) && isString(n.arguments[0]) && n.arguments[0].text === e.route && n.arguments.length > 1) {
      const far = Math.abs(lineOf(sf, n.arguments[0]) - e.line);
      if (!best || far < best.far) best = { far, args: [...n.arguments].slice(1) };
    }
    n.forEachChild(visit);
  };
  visit(sf);
  return (best as { args: Node[] } | null)?.args ?? [];
}

/** Which argument of a class's constructor a property comes from, or the status it always has. */
function argumentFor(cls: any, prop: string): number | string | null {
  const ctor = [...cls.members].find((m: any) => m.kind === SyntaxKind.Constructor) as any;
  const ps: any[] = [...(ctor?.parameters ?? [])];
  const at = (n: any) => ps.findIndex((p) => p.name.kind === SyntaxKind.Identifier && p.name.text === bare(n)?.text);
  const own = ps.findIndex((p) => /^(public|readonly|private|protected)\b/.test(text(p)) && text(p.name) === prop);
  if (own >= 0) return own;
  for (const s of (ctor?.body?.statements ?? []) as Iterable<any>) {
    const x = s.kind === SyntaxKind.ExpressionStatement ? s.expression : null;
    if (x?.kind === SyntaxKind.BinaryExpression && text(x.left) === `this.${prop}`) return bare(x.right).kind === SyntaxKind.NumericLiteral ? bare(x.right).text : at(x.right) >= 0 ? at(x.right) : null;
    if (prop === "message" && x?.kind === SyntaxKind.CallExpression && text(x.expression) === "super" && x.arguments[0]) return at(x.arguments[0]) >= 0 ? at(x.arguments[0]) : null;
  }
  const field = [...cls.members].find((m: any) => m.kind === SyntaxKind.PropertyDeclaration && text(m.name) === prop) as any;
  return bare(field?.initializer)?.kind === SyntaxKind.NumericLiteral ? bare(field.initializer).text : null;
}

type Role = "req" | "res" | "ctx" | "body";
/** What names stand for in a function's body: the request, the response, or what the caller passed. */
interface Scope {
  roles: Map<string, Role>;
  args: Map<string, { node: Node; scope: Scope }>;
}
interface Sent {
  status: string;
  fields: Fields;
  says: string[];
  unread?: boolean;
}
/** An error class whose instances a `catch` turns into an answer: which of its arguments is the status, and which the words. */
interface Caught {
  cls: string; // the class, by where it's declared
  status: number | string; // the argument's place, or a status that's always the same
  words: number | null;
  fields: Fields;
  sent: Sent; // the answer as it's written, with a status that isn't known there
}

class Walk {
  private ck: Checker;
  private p: Project;
  private repo: string;
  private sent: Sent[] = [];
  private takes: Record<string, Taken> = {};
  private files = new Set<string>();
  private inside: string[] = [];
  private caught: Caught[] = [];
  private reached: Node[] = []; // every function the walk went into, for what they throw

  constructor(p: Project, repo: string) {
    this.p = p;
    this.ck = p.checker;
    this.repo = repo;
  }

  contract(): Contract {
    this.thrown();
    const by = new Map<string, Sent[]>();
    for (const s of this.sent) by.set(s.status, [...(by.get(s.status) ?? []), s]);
    return {
      answers: [...by].map(([status, all]) => ({ status, fields: either(all.map((a) => a.fields)), says: [...new Set(all.flatMap((a) => a.says))].sort(), ...(all.some((a) => a.unread) ? { unread: all.filter((a) => a.unread).length } : {}) })),
      takes: this.takes,
      files: [...this.files],
    };
  }

  /** A handler as it was registered: a function, a name for one, or a function wrapped by another. */
  handler(n: any, depth = 0): void {
    n = bare(n);
    if (!n || depth > 5) return;
    if (isFn(n)) return this.run(n, null);
    if (n.kind === SyntaxKind.Identifier || n.kind === SyntaxKind.PropertyAccessExpression) {
      const d: any = this.declared(n);
      if (d) this.handler(isFn(d) ? d : (d.initializer ?? null), depth + 1);
      return;
    }
    if (n.kind === SyntaxKind.CallExpression) {
      if (n.expression.kind === SyntaxKind.PropertyAccessExpression && n.expression.name.text === "bind") return this.handler(n.expression.expression, depth + 1);
      const wrapper: any = this.declared(n.expression);
      if (wrapper) this.run(isFn(wrapper) ? wrapper : bare(wrapper.initializer), null, true);
      for (const a of n.arguments) this.handler(a, depth + 1);
      return;
    }
    if (n.kind === SyntaxKind.ArrayLiteralExpression) for (const x of n.elements) this.handler(x, depth + 1);
  }

  /** The declaration a name refers to, when it's the repo's own code. */
  private declared(n: any): Node | null {
    const at = n.kind === SyntaxKind.PropertyAccessExpression ? n.name : n;
    let s = this.ck.getSymbolAtLocation(at);
    if (s && s.flags & SymbolFlags.Alias) s = this.ck.getAliasedSymbol(s);
    const h = s?.valueDeclaration ?? s?.declarations[0];
    if (!h || h.path.includes("/node_modules/") || !h.path.toLowerCase().startsWith(this.repo.toLowerCase() + "/")) return null;
    return h.resolve(this.p) ?? null;
  }

  private run(fn: any, from: { args: Node[]; scope: Scope } | null, wrapper = false, around?: Scope): void {
    if (!isFn(fn) || !fn.body) return;
    const id = `${fn.getSourceFile().fileName}:${fn.pos}`;
    if (this.inside.includes(id) || this.inside.length > 6) return;
    this.files.add(relative(this.repo, fn.getSourceFile().fileName));
    this.reached.push(fn);
    const ps: any[] = [...fn.parameters];
    const scope = this.enter(fn, from, around);
    if (!from && !wrapper) this.params(ps, scope);
    this.inside.push(id);
    this.body(fn.body, scope);
    this.inside.pop();
  }
  /** What names stand for inside a function. `around`: where it was written, when it uses names from there. */
  private enter(fn: any, from: { args: Node[]; scope: Scope } | null, around?: Scope): Scope {
    const scope: Scope = { roles: new Map(around?.roles), args: new Map(around?.args) };
    const ps: any[] = [...fn.parameters];
    if (around) for (const p of ps) if (p.name.kind === SyntaxKind.Identifier) scope.roles.delete(p.name.text), scope.args.delete(p.name.text);
    if (from) {
      ps.forEach((p, i) => {
        const a = bare(from.args[i]);
        if (!a) return;
        const role = this.role(a, from.scope);
        if (p.name.kind === SyntaxKind.Identifier) {
          if (role) scope.roles.set(p.name.text, role);
          else scope.args.set(p.name.text, { node: a, scope: from.scope });
        } else if (role) this.unpack(p.name, role, scope);
      });
    }
    return scope;
  }
  /** The function a name stands for, when the caller passed one: `work` in `answer(req, work)`. */
  private passed(n: any, scope: Scope): { fn: any; scope: Scope } | null {
    n = bare(n);
    if (n?.kind !== SyntaxKind.Identifier || !scope.args.has(n.text)) return null;
    const v = this.value(n, scope);
    if (isFn(v.node)) return { fn: v.node, scope: v.scope };
    if (v.node?.kind !== SyntaxKind.Identifier && v.node?.kind !== SyntaxKind.PropertyAccessExpression) return null;
    const d: any = this.declared(v.node);
    const fn = d && (isFn(d) ? d : bare(d.initializer));
    return isFn(fn) ? { fn, scope: { roles: new Map(), args: new Map() } } : null;
  }
  /** Where a value comes from when a passed function made it: what that function gives back. Null when it's nobody's but its own. */
  private through(n: any, scope: Scope, depth = 0): { node: any; scope: Scope }[] | null {
    if (depth > 6) return null;
    const v = this.value(n, scope);
    let at = v.node;
    if (at?.kind === SyntaxKind.Identifier) {
      const d: any = this.declared(at);
      if (d?.kind !== SyntaxKind.VariableDeclaration || !d.initializer) return null;
      at = bare(d.initializer);
    }
    if (at?.kind !== SyntaxKind.CallExpression) return null;
    const f = this.passed(at.expression, v.scope);
    if (!f) return null;
    const inner = this.enter(f.fn, { args: [...at.arguments], scope: v.scope }, f.scope);
    return returned(f.fn).flatMap((r) => this.through(r, inner, depth + 1) ?? [this.value(r, inner)]);
  }

  /** (req, res, next) in Express and Fastify; (c) in Hono; (request) in Next.js and the like. */
  private params(ps: any[], scope: Scope) {
    const name = (p: any) => (p?.name.kind === SyntaxKind.Identifier ? (p.name.text as string) : null);
    if (ps.length === 4) ps = ps.slice(1); // (error, req, res, next)
    const [a, b] = ps;
    const first = name(a);
    if (first && /^(c|ctx|context)$/.test(first)) scope.roles.set(first, "ctx");
    else if (first) scope.roles.set(first, "req");
    else if (a) this.unpack(a.name, "req", scope);
    const second = name(b);
    if (second && !/^(ctx|context|next|props|params|_)$/.test(second) && first !== "c") scope.roles.set(second, "res");
  }

  private role(n: any, scope: Scope): Role | null {
    n = bare(n);
    if (!n) return null;
    if (n.kind === SyntaxKind.Identifier) return scope.roles.get(n.text) ?? null;
    if (n.kind === SyntaxKind.PropertyAccessExpression) {
      const of = this.role(n.expression, scope);
      if (of === "req" && n.name.text === "body") return "body";
      if ((of === "ctx" && n.name.text === "req") || (of === "req" && n.name.text === "request")) return "req"; // Remix passes { request, params }
    }
    // req.json().catch(() => null), and a helper that does no more than read it
    if (n.kind === SyntaxKind.CallExpression && n.expression.kind === SyntaxKind.PropertyAccessExpression && n.expression.name.text === "catch") return this.role(n.expression.expression, scope);
    if (n.kind === SyntaxKind.CallExpression && n.expression.kind === SyntaxKind.Identifier && [...n.arguments].some((a: any) => this.role(a, scope) === "req")) return this.readsBody(n, scope) ? "body" : null;
    if (n.kind === SyntaxKind.CallExpression && n.expression.kind === SyntaxKind.PropertyAccessExpression && /^(json|formData|parseBody)$/.test(n.expression.name.text) && this.role(n.expression.expression, scope) === "req") return "body";
    return null;
  }

  private readers = new Set<Node>();
  /** Whether a helper that's given the request gives back its body, and nothing else but an empty one. */
  private readsBody(call: any, scope: Scope): boolean {
    const d: any = this.declared(call.expression);
    const fn = d && (isFn(d) ? d : bare(d.initializer));
    if (!isFn(fn) || !/\.(json|formData|parseBody)\(\)/.test(text(fn.body)) || this.readers.has(fn)) return false;
    this.readers.add(fn);
    const inner = this.enter(fn, { args: [...call.arguments], scope });
    let read = 0;
    const is = (n: any): boolean => {
      n = bare(n);
      if (n?.kind === SyntaxKind.ConditionalExpression) return is(n.whenTrue) && is(n.whenFalse);
      if (n?.kind === SyntaxKind.NullKeyword || (n?.kind === SyntaxKind.ObjectLiteralExpression && !n.properties.length)) return true;
      if (n?.kind === SyntaxKind.Identifier && !inner.roles.has(n.text)) {
        const v: any = this.declared(n);
        if (v?.kind === SyntaxKind.VariableDeclaration && v.initializer) return is(v.initializer);
      }
      if (this.role(n, inner) !== "body") return false;
      read++;
      return true;
    };
    const all = returned(fn);
    const yes = all.length > 0 && all.every(is) && read > 0;
    this.readers.delete(fn);
    return yes;
  }

  private take(from: Taken["from"], name: string, type = "?", needed: boolean | null = null) {
    if (from === "header") name = name.toLowerCase();
    this.takes[`${from} ${name}`] ??= { from, name, type, needed };
  }
  /** const { a, b } = the body, or the request itself. */
  private unpack(pattern: any, role: Role | "query" | "headers", scope: Scope) {
    if (pattern.kind !== SyntaxKind.ObjectBindingPattern) return;
    for (const el of pattern.elements) {
      const key = text(el.propertyName ?? el.name);
      if (el.dotDotDotToken) continue;
      if (role === "body") this.take("body", key);
      else if (role === "req" && key === "request" && el.name.kind === SyntaxKind.Identifier) scope.roles.set(el.name.text, "req");
      else if (role === "query") this.take("address", key);
      else if (role === "headers") this.take("header", key.replace(/^['"]|['"]$/g, ""));
      else if (role === "req" && /^(body|query|headers)$/.test(key)) {
        if (el.name.kind === SyntaxKind.Identifier) {
          if (key === "body") scope.roles.set(el.name.text, "body");
        } else this.unpack(el.name, key as "body", scope);
      }
    }
  }

  private body(root: Node, scope: Scope): void {
    const visit = (n: any): void => {
      if (n.kind === SyntaxKind.VariableDeclaration && n.initializer) this.assigned(n, scope);
      if (n.kind === SyntaxKind.PropertyAccessExpression || n.kind === SyntaxKind.ElementAccessExpression) this.access(n, scope);
      if (n.kind === SyntaxKind.CallExpression) {
        if (!this.answer(n, scope)) this.call(n, scope);
        this.input(n, scope);
      }
      if (n.kind === SyntaxKind.NewExpression) this.made(n, scope);
      n.forEachChild(visit);
    };
    visit(root);
  }

  private assigned(n: any, scope: Scope) {
    const init = bare(n.initializer);
    const role = this.role(init, scope);
    if (n.name.kind === SyntaxKind.Identifier) {
      if (role) scope.roles.set(n.name.text, role);
      const as = n.type ?? (n.initializer.kind === SyntaxKind.AsExpression ? n.initializer.type : null);
      if (role === "body" && as) this.typed(this.ck.getTypeAtLocation(n.name));
      return;
    }
    if (role) return this.unpack(n.name, role, scope);
    if (init?.kind === SyntaxKind.PropertyAccessExpression && this.role(init.expression, scope) === "req" && /^(query|headers)$/.test(init.name.text)) this.unpack(n.name, init.name.text, scope);
  }
  /** A body with a type of its own, or one a schema checked: its fields. */
  private typed(t: Type | undefined) {
    if (!t || t.flags & (TypeFlags.Any | TypeFlags.Unknown)) return;
    for (const [k, f] of Object.entries(this.fields(t))) if (k && !k.includes("[]")) this.takes[`body ${k}`] = { from: "body", name: k, type: f.type, needed: !f.optional };
  }

  private access(n: any, scope: Scope) {
    const key = n.kind === SyntaxKind.ElementAccessExpression ? (isString(n.argumentExpression) ? n.argumentExpression.text : null) : n.name.text;
    if (!key) return;
    const of = bare(n.expression);
    const called = n.parent?.kind === SyntaxKind.CallExpression && n.parent.expression === n;
    if (called) return; // body.trim() isn't a field
    if (this.role(of, scope) === "body") return this.take("body", key);
    if (of?.kind !== SyntaxKind.PropertyAccessExpression || this.role(of.expression, scope) !== "req") return;
    if (of.name.text === "query") this.take("address", key);
    if (of.name.text === "headers") this.take("header", key);
  }

  private input(n: any, scope: Scope) {
    const f = n.expression;
    if (f.kind !== SyntaxKind.PropertyAccessExpression) return;
    const name = f.name.text;
    const arg = n.arguments[0];
    const of = bare(f.expression);
    if (/^(parse|parseAsync|safeParse|safeParseAsync)$/.test(name) && arg && this.role(arg, scope) === "body") {
      let t = this.ck.getTypeAtLocation(n);
      if (t && /Async$/.test(name)) t = this.awaited(t);
      if (t && /^safe/.test(name)) {
        const data = (t.isUnionType() ? (t.getTypes() ?? []) : [t]).map((x) => this.ck.getPropertyOfType(x, "data")).find((x) => x && !(this.ck.getTypeOfSymbol(x)!.flags & TypeFlags.Undefined));
        t = data && this.ck.getTypeOfSymbol(data);
      }
      return this.typed(t);
    }
    if (!isString(arg)) return;
    if (name === "get" && /searchParams$/.test(text(of))) return this.take("address", arg.text);
    if (name === "get" && of?.kind === SyntaxKind.PropertyAccessExpression && of.name.text === "headers" && this.role(of.expression, scope) === "req") return this.take("header", arg.text);
    if (/^(get|getAll)$/.test(name) && this.role(of, scope) === "body") return this.take("body", arg.text); // form data
    if (this.role(of, scope) !== "req") return;
    if (name === "query") this.take("address", arg.text);
    if (name === "header" || name === "get") this.take("header", arg.text);
  }
  private awaited(t: Type): Type | undefined {
    return t.isTypeReference() ? this.ck.getTypeArguments(t)[0] : t;
  }

  /** The value a name stands for, when the caller passed it. */
  private value(n: any, scope: Scope): { node: any; scope: Scope } {
    n = bare(n);
    for (let i = 0; i < 6 && n?.kind === SyntaxKind.Identifier && scope.args.has(n.text); i++) {
      const a = scope.args.get(n.text)!;
      n = bare(a.node);
      scope = a.scope;
    }
    return { node: n, scope };
  }
  private statusOf(n: any, scope: Scope): string {
    if (!n) return "200";
    const v = this.value(n, scope).node;
    if (v.kind === SyntaxKind.NumericLiteral) return v.text;
    const t = this.ck.getTypeAtLocation(v);
    const all = t ? (t.isUnionType() ? (t.getTypes() ?? []) : [t]) : [];
    const lits = all.map((x) => (x.isNumberLiteralType() ? String(x.value) : null));
    return lits.length === 1 && lits[0] ? lits[0] : "?";
  }
  private initStatus(n: any, scope: Scope): string {
    if (!n) return "200";
    const v = this.value(n, scope);
    if (v.node.kind === SyntaxKind.NumericLiteral) return v.node.text;
    if (v.node.kind !== SyntaxKind.ObjectLiteralExpression) return "?";
    for (const p of v.node.properties) {
      if (p.kind === SyntaxKind.SpreadAssignment) return "?";
      if (text(p.name) === "status") return this.statusOf(p.initializer ?? p.name, v.scope);
    }
    return "200";
  }

  private send(status: string, what: any, scope: Scope, plain?: string) {
    if (plain) return void this.sent.push({ status, fields: { "": { type: plain, optional: false } }, says: isString(what) ? [what.text] : [] });
    if (!what) return void this.sent.push({ status, fields: { "": { type: "nothing", optional: false } }, says: [] });
    const made = this.through(what, scope);
    // an answer a passed function made whole is read where it's made
    const all = (made ?? [this.value(what, scope)]).filter((v) => !made || !/^(Next)?Response$/.test(this.typeOf(v.node)?.getSymbol?.()?.name ?? ""));
    if (!all.length) return;
    const fields = either(all.map((v) => this.fieldsOf(v.node, v.scope)));
    const says: string[] = [];
    if (/^[45]/.test(status)) for (const v of all) {
      if (isString(v.node)) says.push(v.node.text);
      if (v.node.kind === SyntaxKind.ObjectLiteralExpression) {
        for (const p of v.node.properties) {
          const x = p.kind === SyntaxKind.ShorthandPropertyAssignment ? this.value(p.name, v.scope).node : p.initializer ? this.value(p.initializer, v.scope).node : null;
          if (isString(x)) says.push(x.text);
        }
      }
    }
    this.sent.push({ status, fields, says });
  }
  /** An object written out here is read key by key, so what a caller passed keeps its own type. */
  private typeOf(n: any): Type | undefined {
    const t = this.ck.getTypeAtLocation(n);
    return t?.getSymbol?.()?.name === "Promise" ? this.awaited(t) : t;
  }
  private fieldsOf(n: any, scope: Scope): Fields {
    const t = this.typeOf(n);
    const out = t ? this.fields(t) : { "": { type: "?", optional: false } };
    if (n.kind !== SyntaxKind.ObjectLiteralExpression || !scope.args.size) return out;
    for (const p of n.properties) {
      const x = p.kind === SyntaxKind.ShorthandPropertyAssignment ? p.name : p.initializer;
      if (!x || !p.name || bare(x).kind !== SyntaxKind.Identifier || !scope.args.has(bare(x).text)) continue;
      const v = this.value(x, scope);
      const key = text(p.name).replace(/^['"]|['"]$/g, "");
      const vt = this.ck.getTypeAtLocation(v.node);
      if (!vt || vt.flags & (TypeFlags.Any | TypeFlags.Unknown)) continue;
      const decl = out[key]?.decl;
      for (const k of Object.keys(out)) if (k === key || k.startsWith(key + ".") || k.startsWith(key + "[")) delete out[k];
      for (const [k, f] of Object.entries(this.fields(vt, isString(v.node) || v.node.kind === SyntaxKind.NumericLiteral))) out[k ? (k.startsWith("[") ? key + k : `${key}.${k}`) : key] = k ? f : { ...f, decl };
    }
    return out;
  }

  /** `res.status(404).json(x)`, `c.json(x, 404)`, `Response.json(x, { status })`. True when this call is an answer. */
  private answer(n: any, scope: Scope): boolean {
    const f = n.expression;
    const [a, b] = n.arguments;
    if (f.kind === SyntaxKind.Identifier) {
      if (f.text === "json" && /^@?(remix-run|react-router)/.test(this.packageOf(f))) return this.send(this.initStatus(b, scope), a, scope), true;
      return false;
    }
    if (f.kind !== SyntaxKind.PropertyAccessExpression) return false;
    const name = f.name.text;
    const of = bare(f.expression);
    if (of.kind === SyntaxKind.Identifier && /^(Next)?Response$/.test(of.text)) {
      if (name === "json") {
        this.send(this.initStatus(b, scope), a, scope);
        this.catches(n, a, b, scope);
      }
      else if (name === "redirect") this.send("redirect", null, scope, "a redirect");
      else return false;
      return true;
    }
    if (this.role(of, scope) === "ctx") {
      if (name === "json") this.send(b ? this.initStatus(b, scope) : this.set(n, scope), a, scope);
      else if (name === "text" || name === "html" || name === "body") this.send(this.initStatus(b, scope), a, scope, name === "body" && kindOf(bare(a)) === SyntaxKind.NullKeyword ? "nothing" : name === "html" ? "a page" : "text");
      else if (name === "redirect") this.send("redirect", null, scope, "a redirect");
      else if (name === "notFound") this.send("404", null, scope, "text");
      else return false;
      return true;
    }
    // a chain that starts at the response: res.status(404).json(x)
    let status: string | null = null;
    let root = of;
    while (root.kind === SyntaxKind.CallExpression && root.expression.kind === SyntaxKind.PropertyAccessExpression) {
      if (/^(status|code)$/.test(root.expression.name.text) && root.arguments[0]) status ??= this.statusOf(root.arguments[0], scope);
      root = bare(root.expression.expression);
    }
    if (this.role(root, scope) !== "res") return false;
    const st = () => status ?? this.set(n, scope);
    if (/^(json|jsonp)$/.test(name)) {
      const s = st();
      this.send(s, a, scope);
      const by = of.kind === SyntaxKind.CallExpression && /^(status|code)$/.test(of.expression.name?.text ?? "") ? of.arguments[0] : null;
      if (s === "?" && by) this.catches(n, a, by, scope);
    }
    else if (name === "send" || name === "end") {
      const v = a && bare(a);
      const js = v?.kind === SyntaxKind.CallExpression && text(v.expression) === "JSON.stringify";
      const t = v && !js ? this.ck.getTypeAtLocation(v) : null;
      this.send(st(), js ? v.arguments[0] : a, scope, js || !a || !t || !(t.flags & TypeFlags.StringLike) ? undefined : "text");
    } else if (name === "sendStatus") this.send(this.statusOf(a, scope), null, scope, "text");
    else if (name === "redirect") this.send("redirect", null, scope, "a redirect");
    else if (name === "render") this.send(st(), null, scope, "a page");
    else if (name === "sendFile" || name === "download") this.send(st(), null, scope, "a file");
    else return false;
    return true;
  }
  /** `json({ error: e.message }, { status: e.status })`: the answer is whatever was thrown, so what's thrown is looked for. */
  private catches(call: any, body: any, by: any, scope: Scope) {
    const last = this.sent.at(-1);
    if (last?.status !== "?" || !by) return;
    let st = this.value(by, scope).node;
    if (st?.kind === SyntaxKind.ObjectLiteralExpression) st = bare([...st.properties].find((p: any) => text(p.name) === "status")?.initializer);
    if (st?.kind !== SyntaxKind.PropertyAccessExpression) return;
    const cls = this.classOf(st.expression);
    if (!cls) return;
    const what = this.value(body, scope).node;
    let words: number | null = null;
    if (what?.kind === SyntaxKind.ObjectLiteralExpression)
      for (const p of what.properties) {
        const x = bare(p.initializer);
        if (words === null && x?.kind === SyntaxKind.PropertyAccessExpression && text(x.expression) === text(st.expression) && x.name.text !== st.name.text) {
          const i = argumentFor(cls, x.name.text);
          if (typeof i === "number" && /message|error|reason|detail/i.test(x.name.text)) words = i;
        }
      }
    const status = argumentFor(cls, st.name.text);
    if (status !== null) this.caught.push({ cls: this.idOf(cls), status, words, fields: last.fields, sent: last });
  }
  private idOf = (n: any) => `${n.getSourceFile().fileName}:${n.pos}`;
  /** The repo's own class a value is an instance of. */
  private classOf(n: any): any {
    const h = this.typeOf(bare(n))?.getSymbol?.()?.declarations?.[0];
    const d: any = h && !h.path.includes("/node_modules/") ? h.resolve(this.p) : null;
    return d?.kind === SyntaxKind.ClassDeclaration ? d : null;
  }
  /** Every error the reached code throws that a `catch` answers with. */
  private thrown() {
    if (!this.caught.length) return;
    const seen = new Set<string>();
    const found = new Map<Caught, Sent[]>(this.caught.map((c) => [c, []]));
    const unknown = new Set<Caught>();
    const look = (fn: any, depth: number) => {
      const id = this.idOf(fn);
      if (seen.has(id) || depth > 8) return;
      seen.add(id);
      this.files.add(relative(this.repo, fn.getSourceFile().fileName));
      const visit = (n: any): void => {
        if (n.kind === SyntaxKind.NewExpression && n.expression.kind === SyntaxKind.Identifier) {
          const cls: any = this.declared(n.expression);
          if (cls?.kind === SyntaxKind.ClassDeclaration)
            for (const c of this.caught) {
              if (this.idOf(cls) === c.cls) found.get(c)!.push(this.refusal(n, c));
              else if (this.extendsFrom(cls, c.cls)) unknown.add(c);
            }
        } else if (n.kind === SyntaxKind.CallExpression) {
          const f = bare(n.expression);
          if (f.kind === SyntaxKind.Identifier || f.kind === SyntaxKind.PropertyAccessExpression) {
            const d: any = this.declared(f);
            const to = d && (isFn(d) ? d : bare(d.initializer));
            if (isFn(to)) look(to, depth + 1);
          }
        }
        n.forEachChild(visit);
      };
      visit(fn);
    };
    for (const fn of [...this.reached]) look(fn, 0);
    for (const [c, all] of found) {
      if (!all.length) continue;
      if (!unknown.has(c)) this.sent = this.sent.filter((s) => s !== c.sent);
      this.sent.push(...all);
    }
  }
  private extendsFrom(cls: any, id: string): boolean {
    for (let at = cls, i = 0; at && i < 5; i++) {
      const up = /\bextends\s+(\w+)/.exec(text(at).split("{")[0]) && [...(at.heritageClauses ?? [])].flatMap((h: any) => [...h.types]).map((t: any) => t.expression)[0];
      at = up?.kind === SyntaxKind.Identifier ? this.declared(up) : null;
      if (at && this.idOf(at) === id) return true;
    }
    return false;
  }
  private refusal(n: any, c: Caught): Sent {
    const args: any[] = [...(n.arguments ?? [])];
    const none: Scope = { roles: new Map(), args: new Map() };
    const status = typeof c.status === "string" ? c.status : args[c.status] ? this.statusOf(args[c.status], none) : "?";
    const says = c.words === null ? null : this.sentences(args[c.words]);
    return { status, fields: c.fields, says: says ?? [], ...(c.words !== null && !says ? { unread: true } : {}) };
  }
  /**
   * Every sentence a value can be, as they're written: one of two, one from a list kept in a constant. Null when any of
   * them can't be told: some of the words would read as all of them.
   */
  private sentences(n: any, depth = 0): string[] | null {
    n = bare(n);
    if (!n || depth > 5) return null;
    if (isString(n)) return [n.text];
    // `More than the ${left} left` says "More than the … left"
    if (n.kind === SyntaxKind.TemplateExpression) return [text(n).slice(1, -1).replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, "…")];
    const all = (xs: any[]) => {
      const got = xs.map((x) => this.sentences(x, depth + 1));
      return got.length && got.length <= 12 && got.every((g) => g) ? got.flatMap((g) => g!) : null;
    };
    if (n.kind === SyntaxKind.ConditionalExpression) return all([n.whenTrue, n.whenFalse]);
    if (n.kind === SyntaxKind.BinaryExpression && /^(\?\?|\|\|)$/.test(text(n.operatorToken))) return all([n.left, n.right]);
    if (n.kind === SyntaxKind.Identifier) {
      const made = this.constant(n);
      return made && this.sentences(made, depth + 1);
    }
    // `closedSays(client.name)`: whatever the repo's own function gives back, each time it returns
    if (n.kind === SyntaxKind.CallExpression && /^(Identifier|PropertyAccessExpression)$/.test(SyntaxKind[bare(n.expression).kind])) {
      const d: any = this.declared(bare(n.expression));
      const fn = d && (isFn(d) ? d : /^const\b/.test(text(d.parent)) ? bare(d.initializer) : null);
      if (!isFn(fn) || !fn.body) return null;
      if (fn.body.kind !== SyntaxKind.Block) return all([fn.body]);
      const given: any[] = [];
      const visit = (x: any): void => {
        if (isFn(x)) return;
        if (x.kind === SyntaxKind.ReturnStatement) given.push(x.expression);
        x.forEachChild(visit);
      };
      fn.body.forEachChild(visit);
      return all(given);
    }
    if (n.kind === SyntaxKind.ElementAccessExpression || n.kind === SyntaxKind.PropertyAccessExpression) {
      const list = bare(this.constant(bare(n.expression)));
      if (list?.kind !== SyntaxKind.ObjectLiteralExpression) return null;
      const own = [...list.properties];
      if (!own.every((p: any) => p.kind === SyntaxKind.PropertyAssignment && p.name.kind !== SyntaxKind.ComputedPropertyName)) return null;
      const key = n.kind === SyntaxKind.PropertyAccessExpression ? n.name.text : isString(bare(n.argumentExpression)) ? bare(n.argumentExpression).text : null;
      return all(own.filter((p: any) => key === null || p.name.text === key).map((p: any) => p.initializer));
    }
    return null;
  }
  /** What a `const` was given. */
  private constant(n: any): any {
    const d: any = n?.kind === SyntaxKind.Identifier ? this.declared(n) : null;
    return d?.kind === SyntaxKind.VariableDeclaration && d.name.kind === SyntaxKind.Identifier && /^const\b/.test(text(d.parent)) ? d.initializer : null;
  }

  /** A status set on its own, before the answer: `res.status(404);` or `res.statusCode = 404;` in this block or one around it. */
  private set(n: any, scope: Scope): string {
    for (let at = n; at?.parent && !isFn(at); at = at.parent) {
      if (at.parent.kind !== SyntaxKind.Block) continue;
      const all = [...at.parent.statements];
      for (const s of all.slice(0, all.indexOf(at)).reverse()) {
        const x = s.kind === SyntaxKind.ExpressionStatement ? s.expression : null;
        if (x?.kind === SyntaxKind.CallExpression && x.expression.kind === SyntaxKind.PropertyAccessExpression && /^(status|code)$/.test(x.expression.name.text) && this.role(x.expression.expression, scope)) return this.statusOf(x.arguments[0], scope);
        if (x?.kind === SyntaxKind.BinaryExpression && /\.(statusCode|status)$/.test(text(x.left)) && this.role(x.left.expression, scope)) return this.statusOf(x.right, scope);
        if (/\.(statusCode\s*=[^=]|status\(|code\()/.test(text(s)) && !/\.(json|send|end)\(/.test(text(s))) return "?"; // set in some cases only
      }
    }
    return "200";
  }
  private packageOf(id: any): string {
    const imp = (id.getSourceFile().statements as any[]);
    for (const s of imp) if (s.kind === SyntaxKind.ImportDeclaration && new RegExp(`\\b${id.text}\\b`).test(text(s.importClause))) return s.moduleSpecifier.text;
    return "";
  }

  /** `new Response(JSON.stringify(x), { status })`, and errors a framework turns into an answer. */
  private made(n: any, scope: Scope) {
    const name = text(n.expression);
    const [a, b] = n.arguments ?? [];
    if (/^(Next)?Response$/.test(name)) {
      const v = a && this.value(a, scope);
      if (v?.node.kind === SyntaxKind.CallExpression && text(v.node.expression) === "JSON.stringify") this.send(this.initStatus(b, scope), v.node.arguments[0], v.scope);
      else this.send(this.initStatus(b, scope), a, scope, !a || kindOf(v?.node) === SyntaxKind.NullKeyword ? "nothing" : "text");
    } else if (name === "HTTPException" && /^hono/.test(this.packageOf(n.expression))) {
      const m = b && [...(b.properties ?? [])].find((p: any) => text(p.name) === "message");
      this.send(this.statusOf(a, scope), m ? this.value(m.initializer ?? m.name, scope).node : null, scope, "text");
    }
  }

  /** A call into the repo's own code that may answer, or read the request. */
  private call(n: any, scope: Scope) {
    const args: any[] = [...n.arguments];
    const passes = args.some((a) => this.role(a, scope));
    const fn = bare(n.expression);
    if (fn.kind !== SyntaxKind.Identifier && fn.kind !== SyntaxKind.PropertyAccessExpression) return;
    const given = this.passed(fn, scope);
    if (given) return this.run(given.fn, { args, scope }, false, given.scope);
    const d: any = this.declared(fn);
    const to = d && (isFn(d) ? d : bare(d.initializer));
    if (!isFn(to) || (!passes && !/\bResponse\b|\bHTTPException\b/.test(text(to.body)))) return;
    this.run(to, { args, scope });
  }

  // ---------------------------------------------------------------- types, in words

  private fields(t: Type, literal = false): Fields {
    const out: Fields = {};
    this.flat(literal ? (this.ck.getBaseTypeOfLiteralType(t) ?? t) : t, "", out, { optional: false }, []);
    return out;
  }
  private flat(t: Type, at: string, out: Fields, f: Omit<Field, "type">, above: number[]) {
    const all = t.isUnionType() ? [...(t.getTypes() ?? [])] : [t];
    const optional = f.optional || (at !== "" && all.some((x) => x.flags & (TypeFlags.Undefined | TypeFlags.Void)));
    const nul = all.some((x) => x.flags & TypeFlags.Null);
    const real = all.filter((x) => !(x.flags & (TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Null | TypeFlags.Never)));
    const put = (type: string) => (out[at] = { ...f, type: type !== "?" && nul ? `${type} or null` : type, optional });
    if (!real.length) return void (out[at] = { ...f, type: nul ? "null" : "nothing", optional });
    if (nul) put(""); // `or null` on whatever it turns out to be
    if (real.some((x) => x.flags & (TypeFlags.Any | TypeFlags.Unknown) || x.isErrorType())) return void (out[at] = { ...f, type: "?", optional });
    const words = real.map((x) => this.word(x));
    if (words.every((w) => w !== null)) {
      const w = words as string[];
      return void put(w.includes("true") && w.includes("false") ? oneOf([...w.filter((x) => x !== "true" && x !== "false"), "boolean"]) : w.length > 12 ? "string" : oneOf(w));
    }
    const lists = real.filter((x) => this.ck.isArrayType(x) || this.ck.isTupleType(x));
    if (above.length > 5 || real.some((x) => above.includes(x.id))) return void put(lists.length ? "list" : "object");
    if (lists.length) {
      if (lists.length !== real.length) return void put("?");
      const items = lists.flatMap((x) => [...(x.isTypeReference() ? this.ck.getTypeArguments(x) : [])]);
      const inner = either(items.map((x) => {
        const o: Fields = {};
        this.flat(x, "", o, { optional: false }, [...above, t.id]);
        return o;
      }));
      const kind = inner[""]?.type ?? "nothing";
      if (Object.keys(inner).length <= 1 && !/^(object|list)/.test(kind)) return void put(kind === "?" || kind === "nothing" ? "list" : `list of ${kind}`);
      put("list");
      for (const [k, v] of Object.entries(inner)) if (k) out[k.startsWith("[") ? `${at}[]${k}` : `${at}[].${k}`] = v;
      return;
    }
    if (words.some((w) => w !== null)) return void put("?"); // sometimes a word, sometimes an object
    const parts = real.map((x) => {
      const o: Fields = {};
      for (const p of this.ck.getPropertiesOfType(x)) {
        const pt = this.ck.getTypeOfSymbol(p);
        if (!pt || p.flags & SymbolFlags.Method || (pt.flags & TypeFlags.Object && this.ck.getSignaturesOfType(pt, 0).length)) continue;
        this.flat(pt, p.name, o, { optional: !!(p.flags & SymbolFlags.Optional), decl: declsOf(p)[0] }, [...above, ...real.map((r) => r.id)]);
      }
      if (this.ck.getIndexInfosOfType(x).length) o["(any name)"] = { type: "?", optional: true };
      return o;
    });
    put("object");
    for (const [k, v] of Object.entries(either(parts))) out[at ? `${at}.${k}` : k] = v;
  }
  /** A value with no fields of its own, in a word; null for lists and objects. */
  private word(t: Type): string | null {
    if (t.isStringLiteralType()) return JSON.stringify(t.value);
    if (t.isNumberLiteralType()) return String(t.value);
    if (t.flags & TypeFlags.BooleanLiteral) return (t as any).intrinsicName || String((t as any).value);
    if (t.flags & TypeFlags.StringLike) return "string";
    if (t.flags & TypeFlags.NumberLike) return "number";
    if (t.flags & TypeFlags.BooleanLike) return "boolean";
    if (t.flags & TypeFlags.BigIntLike) return "number";
    if (t.getSymbol?.()?.name === "Date") return "date";
    return null;
  }
}

/** One shape for several: a field that isn't in all of them may be missing. */
function either(all: Fields[]): Fields {
  if (all.length < 2) return all[0] ?? {};
  const out: Fields = {};
  for (const k of new Set(all.flatMap((f) => Object.keys(f)))) {
    const has = all.map((f) => f[k]).filter(Boolean);
    const up = /^(.*?)(\[\]|\.)?[^.[\]]*$/.exec(k)![1];
    const could = k ? all.filter((f) => !up || f[up]).length : all.length;
    const types = [...new Set(has.map((h) => h.type))];
    out[k] = { ...has[0], type: types.includes("?") ? "?" : oneOf(types), optional: has.length < could || has.some((h) => h.optional) };
  }
  return out;
}

