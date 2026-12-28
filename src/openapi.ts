/**
 * Endpoints as an OpenAPI (or Swagger) file declares them. YAML is read by a small reader of the part these files use:
 * maps, lists, quoted and plain values, comments and text blocks. Anything else (anchors, tags) is refused, not guessed.
 */

import type { Answer, Fields, Taken } from "./contract.ts";

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Obj = { [k: string]: Json };

export const SPEC_FILE = /(^|\/)(openapi|swagger)([.-][\w.-]*)?\.(json|ya?ml)$/i;

export interface Declared {
  verb: string;
  path: string;
  answers: Answer[];
  takes: Record<string, Taken>;
}

const obj = (x: Json | undefined): Obj => (x && typeof x === "object" && !Array.isArray(x) ? x : {});
const list = (x: Json | undefined): Json[] => (Array.isArray(x) ? x : []);

export function readSpec(text: string, file: string): Declared[] {
  const doc = obj(/\.json$/i.test(file) ? (JSON.parse(text) as Json) : yaml(text));
  if (!doc.openapi && !doc.swagger) throw new Error("it isn't an OpenAPI file");
  const deref = (x: Json | undefined, seen = 0): Obj => {
    const o = obj(x);
    if (typeof o.$ref !== "string") return o;
    if (!o.$ref.startsWith("#/") || seen > 8) return {}; // another file: its shape isn't read
    const at = o.$ref.slice(2).split("/").reduce<Json | undefined>((v, k) => obj(v)[k.replace(/~1/g, "/").replace(/~0/g, "~")], doc);
    return deref(at, seen + 1);
  };
  const flat = (schema: Json | undefined, at: string, out: Fields, optional: boolean, depth: number) => {
    let s = deref(schema);
    if (s.allOf) {
      const parts = list(s.allOf).map((p) => deref(p));
      s = { ...s, type: s.type ?? "object", properties: Object.assign({}, ...parts.map((p) => obj(p.properties)), obj(s.properties)), required: [...parts.flatMap((p) => list(p.required)), ...list(s.required)] };
    }
    const alts = [...list(s.anyOf), ...list(s.oneOf)].map((a) => deref(a));
    const types = (Array.isArray(s.type) ? s.type : [s.type ?? (s.properties ? "object" : s.items ? "array" : null)]).filter((t): t is string => typeof t === "string");
    const nullable = s.nullable === true || types.includes("null") || alts.some((a) => a.type === "null");
    const real = alts.filter((a) => a.type !== "null");
    if (real.length === 1) return void flat({ ...real[0], nullable }, at, out, optional, depth);
    const kinds = types.filter((t) => t !== "null");
    const name = (t: string) => (t === "integer" ? "number" : t === "array" ? "list" : t);
    const or = (t: string) => (nullable ? `${t} or null` : t);
    if (!kinds.length || kinds.length > 1 || depth > 5) {
      out[at] = { type: kinds.length > 1 ? or(kinds.map(name).sort().join(" or ")) : "?", optional };
      return;
    }
    if (kinds[0] === "array") {
      const item = deref(s.items);
      if (item.properties || item.allOf || item.type === "object" || item.type === "array") {
        out[at] = { type: or("list"), optional };
        flat(item, `${at}[]`, out, false, depth + 1);
      } else {
        const inner: Fields = {};
        flat(item, "", inner, false, depth + 1);
        out[at] = { type: or(inner[""]?.type === "?" ? "list" : `list of ${inner[""].type}`), optional };
      }
      return;
    }
    const allowed = list(s.enum).filter((v) => v !== null);
    out[at] = { type: or(allowed.length && allowed.length <= 12 ? oneOf(allowed.map((v) => JSON.stringify(v))) : name(kinds[0])), optional };
    if (kinds[0] !== "object") return;
    const need = new Set(list(s.required));
    for (const [k, v] of Object.entries(obj(s.properties))) flat(v, at ? `${at}.${k}` : k, out, !need.has(k), depth + 1);
  };
  const shape = (schema: Json | undefined): Fields => {
    const out: Fields = {};
    if (schema !== undefined) flat(schema, "", out, false, 0);
    return out;
  };
  const jsonOf = (content: Json | undefined): Json | undefined => {
    const c = obj(content);
    const k = Object.keys(c).find((x) => /json/i.test(x));
    return k ? obj(c[k]).schema : undefined;
  };
  const base = typeof doc.basePath === "string" ? doc.basePath.replace(/\/$/, "") : "";
  const out: Declared[] = [];
  for (const [path, item] of Object.entries(obj(doc.paths))) {
    const p = deref(item);
    for (const verb of ["get", "post", "put", "patch", "delete", "head"]) {
      if (!p[verb]) continue;
      const op = obj(p[verb]);
      const takes: Record<string, Taken> = {};
      const body = (schema: Json | undefined, required: boolean) => {
        const f = shape(schema);
        for (const [k, v] of Object.entries(f)) if (k && !k.includes("[]")) takes[`body ${k}`] = { from: "body", name: k, type: v.type, needed: required && !v.optional };
      };
      for (const raw of [...list(p.parameters), ...list(op.parameters)]) {
        const a = deref(raw);
        if (a.in === "body") body(a.schema, a.required === true);
        const from = a.in === "query" ? "address" : a.in === "header" ? "header" : a.in === "formData" ? "body" : null;
        if (from && typeof a.name === "string") takes[`${from} ${from === "header" ? a.name.toLowerCase() : a.name}`] = { from, name: from === "header" ? a.name.toLowerCase() : a.name, type: shape(a.schema ?? a)[""]?.type ?? "?", needed: a.required === true };
      }
      const rb = deref(op.requestBody);
      if (rb.content) body(jsonOf(rb.content), rb.required === true);
      const answers: Answer[] = Object.entries(obj(op.responses)).map(([status, r]) => {
        const res = deref(r);
        const schema = res.schema ?? jsonOf(res.content);
        return { status: /^\d+$/.test(status) ? status : status.toLowerCase(), fields: shape(schema), says: [] };
      });
      out.push({ verb: verb.toUpperCase(), path: base + path, answers, takes });
    }
  }
  return out;
}

/** The values or types in words like `"open", "shut" or null`; null when they can't be told apart. */
export const partsOf = (t: string): string[] | null => (/^list of /.test(t) ? null : (t.match(/"(?:[^"\\]|\\.)*"|[^\s",][^",]*?(?=,? or |, |$)/g) ?? []).map((x) => x.trim()).filter((x) => x && x !== "or").map((x) => x.replace(/^or /, "")));
export const oneOf = (xs: string[]) => {
  let s = [...new Set(xs.flatMap((x) => partsOf(x) ?? [x]))].sort();
  if (s.includes("string")) s = s.filter((x) => x[0] !== '"'); // any string takes in the ones that are named
  if (s.includes("number")) s = s.filter((x) => !/^-?\d/.test(x));
  s = [...s.filter((x) => x !== "null"), ...s.filter((x) => x === "null")];
  return s.length < 2 ? (s[0] ?? "") : `${s.slice(0, -1).join(", ")} or ${s.at(-1)}`;
};

// ---------------------------------------------------------------- the part of YAML these files use

export function yaml(text: string): Json {
  const lines: { indent: number; text: string; n: number }[] = [];
  const raw = text.replace(/\r\n?/g, "\n").split("\n");
  raw.forEach((l, i) => {
    if (/^\s*(#.*)?$/.test(l) || /^(---|%YAML.*)\s*$/.test(l)) return;
    if (/^\s*\t/.test(l)) throw new Error(`line ${i + 1} is indented with a tab`);
    lines.push({ indent: /^ */.exec(l)![0].length, text: l.trim(), n: i });
  });
  let at = 0;
  let cur = 0; // the line being read, to say where it stopped
  const bad = (what: string, n = cur): never => {
    throw new Error(`line ${n + 1} has ${what}, which isn't read`);
  };
  const plain = (s: string): Json => {
    if (/^[&*!]/.test(s)) bad("an anchor, alias or tag");
    if (s === "" || s === "~" || s === "null") return null;
    if (s === "true" || s === "false") return s === "true";
    return /^-?(0|[1-9]\d*)(\.\d+)?$/.test(s) ? Number(s) : s;
  };
  /** A value on one line: quoted, [a, b], {a: b} or plain. Returns it with what's left. */
  const inline = (s: string, inFlow: boolean): [Json, string] => {
    s = s.trimStart();
    if (s[0] === '"') {
      const m = /^"((?:[^"\\]|\\.)*)"/.exec(s) ?? bad("an open quote");
      return [JSON.parse(m[0].replace(/\\([^"\\/bfnrtu])/g, "$1")) as string, s.slice(m[0].length)];
    }
    if (s[0] === "'") {
      const m = /^'((?:[^']|'')*)'/.exec(s) ?? bad("an open quote");
      return [m[1].replace(/''/g, "'"), s.slice(m[0].length)];
    }
    if (s[0] === "[" || s[0] === "{") {
      const isList = s[0] === "[";
      const arr: Json[] = [];
      const map: Obj = {};
      let rest = s.slice(1).trimStart();
      while (rest[0] !== (isList ? "]" : "}")) {
        if (!rest) bad("a list or map over several lines");
        let v: Json;
        [v, rest] = inline(rest, true);
        rest = rest.trimStart();
        if (isList) arr.push(v);
        else if (rest[0] === ":") {
          const k = String(v);
          [v, rest] = inline(rest.slice(1), true);
          map[k] = v;
        } else map[String(v)] = null;
        rest = rest.trimStart();
        if (rest[0] === ",") rest = rest.slice(1).trimStart();
        else if (rest && rest[0] !== (isList ? "]" : "}")) bad("a list or map it can't follow");
      }
      return [isList ? arr : map, rest.slice(1)];
    }
    const m = (inFlow ? /^(?:[^,\]}:#]|:(?=\S)(?![,\]}])|(?<=\S)#)*/ : /^(?:(?!\s#).)*/).exec(s)!;
    return [plain(m[0].trim()), s.slice(m[0].length)];
  };
  const whole = (s: string): Json => {
    // a list or map that goes on over the next lines
    while (/^[[{]/.test(s) && count(s, /[[{]/g) > count(s, /[\]}]/g) && at < lines.length) s += " " + lines[at++].text.replace(/\s#.*$/, "");
    const [v, rest] = inline(s, false);
    if (rest.trim() && !rest.trim().startsWith("#")) bad("something after a value");
    return v;
  };
  const count = (s: string, rx: RegExp) => s.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "").match(rx)?.length ?? 0;
  const blockText = (head: string, n: number, parent: number): string => {
    const got: string[] = [];
    let i = n + 1;
    for (; i < raw.length && (/^\s*$/.test(raw[i]) || /^ */.exec(raw[i])![0].length > parent); i++) got.push(raw[i].trim());
    while (at < lines.length && lines[at].n < i) at++;
    return got.join(head[0] === ">" ? " " : "\n").trim();
  };
  const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s"'[{&*!|>#-][^#]*?|-[^\s][^#]*?)\s*:(?=\s|$)/;
  const value = (s: string, n: number, indent: number): Json => {
    s = s.trim();
    if (/^[|>][+-]?\d?\s*(#.*)?$/.test(s)) return blockText(s, n, indent);
    if (s && !s.startsWith("#")) {
      let v = whole(s);
      // plain text that goes on over the next, deeper lines
      while (typeof v === "string" && at < lines.length && lines[at].indent > indent) v += " " + lines[at++].text;
      return v;
    }
    const next = lines[at];
    if (next && (next.indent > indent || (next.indent === indent && /^-(\s|$)/.test(next.text)))) return block(next.indent);
    return null;
  };
  const block = (indent: number): Json => {
    if (/^-(\s|$)/.test(lines[at].text)) {
      const arr: Json[] = [];
      while (at < lines.length && lines[at].indent === indent && /^-(\s|$)/.test(lines[at].text)) {
        const l = lines[at];
        const rest = l.text.slice(1).trimStart();
        if (KEY.test(rest)) {
          // "- name: x": a map whose first key is on the dash's line
          l.indent += l.text.length - rest.length;
          l.text = rest;
          arr.push(block(l.indent));
        } else {
          at++;
          cur = l.n;
          arr.push(value(rest, l.n, indent));
        }
      }
      return arr;
    }
    const map: Obj = {};
    while (at < lines.length && lines[at].indent === indent) {
      const l = lines[at];
      cur = l.n;
      const m = KEY.exec(l.text) ?? bad("something that isn't a key and a value", l.n);
      const key = String(inline(m[1], false)[0]);
      if (key === "<<") bad("a merge", l.n);
      at++;
      map[key] = value(l.text.slice(m[0].length), l.n, indent);
    }
    if (at < lines.length && lines[at].indent > indent) bad("indentation it can't follow");
    return map;
  };
  if (!lines.length) return null;
  const doc = KEY.test(lines[0].text) || /^-(\s|$)/.test(lines[0].text) ? block(lines[0].indent) : (at++, whole(lines[0].text));
  if (at < lines.length) bad("something it can't follow");
  return doc;
}
