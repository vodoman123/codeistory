/**
 * Numbers and switches a change alters in the code: a limit, a price, how long something lasts. None of these need show
 * on a screen or in an answer, and tests rarely say them, so they're listed as they are: what it's called there, what
 * it was, what it is, and which requirements' code uses it. Read from the difference, line by line, in any language.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appFiles } from "./beforeafter.ts";
import * as gitlog from "./gitlog.ts";
import { isSourcePath } from "./parse.ts";
import { flowInfo, flowsOfRepo, matchFlows, type Req } from "./reqs.ts";
import type { DB } from "./store.ts";

export interface ChangedValue {
  name: string | null; // what the code calls it
  was: string;
  now: string;
  line: string; // the line as it is now, when it has no name
  path: string;
  at: number;
  reqs: { id: string; title: string; changed: boolean }[]; // whose code uses it; changed: this change rewords it
}

const LITERAL = /(?<![\w.$#])-?(?:0x[\da-f_]+|\d[\d_]*(?:\.\d+)?)(?![\w.])|\b(?:true|false|True|False)\b/gi;
// made-up data, build steps and generated code aren't the app's rules
const ASIDE = /(^|\/)(scripts?|seeds?|fixtures?|mocks?|examples?|migrations?|generated|vendor|dist|build)\/|(^|\/)seed\.|\.(config|gen|min|d)\.[cm]?[jt]s$/i;
const LAYOUT = /\.([jt]sx|vue|svelte|swift|kt)$/; // sizes and spacing live here, and pictures show them: only named constants are read
const NAMED = /(?:^|[\s{(,])(?:export\s+)?(?:(?:private|public|internal|static|final)\s+)*(?:const|let|var|val)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(.+)$/;

const comment = (l: string) => /^\s*(\/\/|\*|\/\*|#(?!\{)|--)/.test(l);
const code = (l: string) => l.replace(/\s+(\/\/|#\s).*$/, "").trim();

/** The two lines when they differ in nothing but numbers and switches. */
function sameButValues(a: string, b: string, path: string): Pick<ChangedValue, "name" | "was" | "now"> | null {
  const [x, y] = [code(a), code(b)];
  if (x === y || comment(a) || comment(b) || /^\s*import\b/.test(a)) return null;
  const blank = (s: string) => s.replace(LITERAL, "\0").replace(/\s+/g, " ");
  if (blank(x) !== blank(y)) return null;
  const named = [NAMED.exec(x), NAMED.exec(y)];
  const tidy = (s: string) => s.replace(/[;,]\s*$/, "").trim();
  if (named[0] && named[1] && named[1][2].length < 60 && !/^[[{(]/.test(named[1][2])) return { name: named[1][1], was: tidy(named[0][2]), now: tidy(named[1][2]) };
  if (LAYOUT.test(path) && !named[1]) return null;
  const [p, q] = [[...x.matchAll(LITERAL)], [...y.matchAll(LITERAL)]];
  const i = q.findIndex((m, k) => m[0] !== p[k][0]);
  if (i < 0) return null;
  const before = y.slice(0, q[i].index);
  if (/\[\s*$/.test(before)) return null; // a place in a list
  return { name: /([A-Za-z_$][\w$]*)["']?\s*[:=]\s*$/.exec(before)?.[1] ?? null, was: p[i][0], now: q[i][0] };
}

function pairs(diff: string): { path: string; at: number; a: string; b: string }[] {
  const out: { path: string; at: number; a: string; b: string }[] = [];
  let path = "";
  let at = 0;
  let gone: string[] = [];
  let come: { at: number; text: string }[] = [];
  const flush = () => {
    if (gone.length === come.length) gone.forEach((a, i) => out.push({ path, at: come[i].at, a, b: come[i].text }));
    // among lines that came and went, a constant with the same name is the same constant
    else
      for (const a of gone) {
        const n = NAMED.exec(code(a))?.[1];
        const b = n && come.find((c) => NAMED.exec(code(c.text))?.[1] === n);
        if (b) out.push({ path, at: b.at, a, b: b.text });
      }
    gone = [];
    come = [];
  };
  for (const l of diff.split("\n")) {
    if (l.startsWith("diff --git ")) flush(), (path = "");
    else if (l.startsWith("+++ ")) path = l.startsWith("+++ b/") ? l.slice(6).replace(/\t$/, "") : "";
    else if (l.startsWith("@@")) {
      flush();
      at = Number(/\+(\d+)/.exec(l)?.[1] ?? 0);
    } else if (!path) continue;
    else if (l.startsWith("-")) gone.push(l.slice(1));
    else if (l.startsWith("+")) come.push({ at: at++, text: l.slice(1) });
  }
  flush();
  return out;
}

export function changedValues(repo: string, db: DB, base: string, reqs: (Req & { changed: boolean })[]): ChangedValue[] {
  const files = Object.keys(appFiles(repo, base)).filter((p) => isSourcePath(p) && !ASIDE.test(p));
  if (!files.length) return [];
  const diff = gitlog.git(repo, ["-c", "core.quotePath=false", "diff", "-U0", "--no-renames", "--no-color", "--no-ext-diff", base, "--", ...files], false);
  const found = pairs(diff).flatMap((p) => {
    const v = sameButValues(p.a, p.b, p.path);
    return v ? [{ ...v, line: code(p.b), path: p.path, at: p.at }] : [];
  });
  if (!found.length) return [];
  // whose code it is: the functions that hold the line, or say the constant's name
  const all = flowsOfRepo(db);
  const memo = new Map<string, string[]>();
  const uses = reqs.map((r) => ({ r, fns: matchFlows(r, all).found.flatMap((f) => flowInfo(repo, db, f.entry, memo, 7)?.fns ?? []) }));
  const sources = (db.prepare("SELECT path FROM files WHERE is_test = 0").all() as { path: string }[]).map((x) => x.path);
  const texts = new Map<string, string[]>();
  const lines = (p: string) => {
    if (!texts.has(p)) {
      try {
        texts.set(p, readFileSync(join(repo, p), "utf8").split("\n"));
      } catch {
        texts.set(p, []);
      }
    }
    return texts.get(p)!;
  };
  return found.map((v) => {
    const at: { path: string; line: number }[] = [{ path: v.path, line: v.at }];
    // a constant of the file's own, or the table of them it's in
    let top = v.at - 1;
    while (top > 0 && /^(\s|[)\]}]|$)/.test(lines(v.path)[top] ?? "")) top--;
    const holder = lines(v.path)[top] ?? "";
    const name = NAMED.exec(code(holder))?.[1];
    if (name && !/=>|\bfunction\b/.test(holder)) {
      const word = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$])`);
      const shared = /^export\b|^(public|internal)\b/.test(holder) || /\.(swift|kt)$/.test(v.path);
      for (const p of shared ? sources : [v.path]) {
        const ls = lines(p);
        if (p !== v.path && !ls.some((l) => word.test(l) && /\bimport\b|\bfrom\b/.test(l)) && !/\.(swift|kt)$/.test(p)) continue;
        ls.forEach((l, i) => (word.test(l) ? at.push({ path: p, line: i + 1 }) : 0));
      }
    }
    const mine = uses.filter((u) => u.fns.some((f) => at.some((x) => x.path === f.path && x.line >= f.start && x.line <= f.end)));
    return { ...v, reqs: mine.map(({ r }) => ({ id: r.id, title: r.title, changed: r.changed })) };
  });
}

/** "DAYS is 365, was 14": in the terminal and on the page. */
export const valueLine = (v: ChangedValue) => (v.name ? `${v.name} is ${v.now}, was ${v.was}` : `${v.now}, was ${v.was}, in: ${v.line.length > 90 ? `${v.line.slice(0, 89)}…` : v.line}`);
