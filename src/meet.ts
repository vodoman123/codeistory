/**
 * Where two features of a change meet: one new endpoint saves what another new one reads, they're for different
 * requirements, and no test uses the second after the first. Merging says nothing about it, and each side's own tests
 * pass. Read from the SQL on each endpoint's way, and from the addresses each test asks for, itself or through its
 * helpers. Whether it matters is for a person: this only says nobody has tried.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { matchScore } from "./httptests.ts";
import { flowInfo, flowsOfRepo } from "./reqs.ts";
import type { DB } from "./store.ts";
import { bodyOf } from "./testbody.ts";

export interface Meeting {
  first: string; // "POST /api/items/:id/done"
  then: string;
  table: string; // what the first saves and the second reads
  reqs: [string, string]; // whose they are
  at: string; // where it's read
}
/** A new endpoint, and every requirement that lists it. */
export interface Side {
  endpoint: string;
  reqs: string[];
}

const NAME = String.raw`["\x60\[]?(\w+)["\x60\]]?`;
const WRITES = new RegExp(String.raw`\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM)\s+${NAME}`, "g");
const READS = new RegExp(String.raw`(?<!\bDELETE\s+)\b(?:FROM|JOIN)\s+${NAME}`, "g");

export function meetings(repo: string, db: DB, added: Side[]): Meeting[] {
  const files = new Map<string, string[]>();
  const text = (p: string) => {
    if (!files.has(p)) {
      try {
        files.set(p, readFileSync(join(repo, p), "utf8").split("\n"));
      } catch {
        files.set(p, []);
      }
    }
    return files.get(p)!;
  };
  const flows = flowsOfRepo(db);
  const sides = added.flatMap((c) => {
    if (!c.reqs.length || /^(GET|HEAD) /.test(c.endpoint)) return [];
    const f = flows.find((x) => x.name === c.endpoint || x.label === c.endpoint);
    const info = f && flowInfo(repo, db, f.entry, files, 7);
    if (!info) return [];
    const writes = new Map<string, boolean>(); // whether it puts something there, or only takes it away
    const reads = new Map<string, string>();
    for (const fn of info.fns) {
      const body = text(fn.path).slice(fn.start - 1, fn.end).join("\n");
      for (const m of body.matchAll(WRITES)) writes.set(m[1].toLowerCase(), !/^DELETE/.test(m[0]) || !!writes.get(m[1].toLowerCase()));
      for (const m of body.matchAll(READS)) if (!reads.has(m[1].toLowerCase())) reads.set(m[1].toLowerCase(), `${fn.path}:${fn.start + body.slice(0, m.index).split("\n").length - 1}`);
    }
    return [{ ...c, writes, reads, fns: info.fns }];
  });
  if (sides.length < 2) return [];
  const tried = together(db, sides.map((s) => s.endpoint), text);
  // what takes a mark off again counts as tried with the one that puts it on
  const undoes = (x: (typeof sides)[number]) => sides.filter((o) => o !== x && o.reqs.some((r) => x.reqs.includes(r)) && [...x.writes].some(([t, puts]) => !puts && o.writes.get(t)));
  const stands = (x: (typeof sides)[number]) => [x, ...undoes(x)];
  const out: Meeting[] = [];
  for (const a of sides) for (const b of sides) {
    if (a === b || a.reqs.some((r) => b.reqs.includes(r))) continue;
    const table = [...a.writes.keys()].find((t) => b.reads.has(t) && !b.writes.has(t));
    // one that no test asks for by its address is tested some other way, or not at all: nothing to say about the two
    if (!table || !tried(a.endpoint) || !tried(b.endpoint)) continue;
    if (!stands(a).some((x) => stands(b).some((y) => tried(x.endpoint, y.endpoint)))) out.push({ first: a.endpoint, then: b.endpoint, table, reqs: [a.reqs[0], b.reqs[0]], at: b.reads.get(table)! });
  }
  // and isn't said again beside it
  const undone = new Map(sides.map((x) => [x.endpoint, undoes(x).map((o) => o.endpoint)]));
  return out.filter((m) => !out.some((o) => o !== m && [m.first, ...undone.get(m.first)!].includes(o.first) && [m.then, ...undone.get(m.then)!].includes(o.then)));
}

/** What's defined on a line: that line, and what's indented under it. */
function ownLines(lines: string[], i: number): string {
  const indent = (l: string) => /^\s*/.exec(l)![0].length;
  let end = i + 1;
  if (/[({\[>=]\s*$|:\s*$/.test(lines[i])) while (end < lines.length && end < i + 80 && (!lines[end].trim() || indent(lines[end]) > indent(lines[i]))) end++;
  return lines.slice(i, end).join("\n");
}

/** Whether a test asks for `a`, and later for `b`, itself or through what it calls in the test files. */
function together(db: DB, endpoints: string[], text: (p: string) => string[]): (a: string, b?: string) => boolean {
  const { bodies, order } = testsIn(db, endpoints, text);
  const runs = bodies.map((b) => order(b.body));
  return (a, b) => runs.some((r) => r.includes(a) && (!b || r.lastIndexOf(b) > r.indexOf(a)));
}
/** What some of the tests call by name, and which of these addresses they ask for; null when none of them can be read. */
export function reachedBy(db: DB, endpoints: string[], text: (p: string) => string[], which: (path: string, line: number) => boolean): { calls: Set<string>; asks: Set<string> } | null {
  const { bodies, order, calls } = testsIn(db, endpoints, text);
  const mine = bodies.filter((b) => which(b.path, b.line));
  return mine.length ? { calls: new Set(mine.flatMap((b) => calls(b.body))), asks: new Set(mine.flatMap((b) => order(b.body))) } : null;
}
function testsIn(db: DB, endpoints: string[], text: (p: string) => string[]) {
  const tests = (db.prepare("SELECT path FROM files WHERE is_test = 1").all() as { path: string }[]).map((r) => r.path);
  const asked = (address: string): string[] => {
    const path = address.replace(/^https?:\/\/[^/]+/, "").replace(/\$?\{[^}]*\}/g, "X").replace(/[?#].*$/, "");
    const scored = endpoints.map((e) => ({ e, n: matchScore(e.split(" ")[1], path) })).filter((x) => x.n > 0);
    const top = Math.max(0, ...scored.map((x) => x.n));
    return scored.filter((x) => x.n === top).map((x) => x.e);
  };
  const helpers = new Map<string, string>(); // what's defined by name in a test file
  const bodies: { path: string; line: number; body: string }[] = [];
  for (const p of tests) {
    const all = text(p).join("\n");
    text(p).forEach((line, i) => {
      if (/^\s*(?:it|test)(?:\.\w+)?\(/.test(line)) {
        const b = bodyOf(all, i + 1, p);
        if (b) bodies.push({ path: p, line: i + 1, body: b });
        return;
      }
      const def = /^\s*(?:export\s+)?(?:async\s+)?(?:function\s+|const\s+|let\s+)?(\w+)\s*(?:[:=]\s*(?:async\s*)?(?:\(|function)|\([^)]*\)\s*(?::[^{]*)?\{)/.exec(line);
      if (def && !/^(if|for|while|switch|catch|return|describe)$/.test(def[1])) helpers.set(def[1], `${helpers.get(def[1]) ?? ""}\n${ownLines(text(p), i).slice(line.indexOf(def[1]) + def[1].length)}`);
    });
  }
  /** Every address asked for, in the order it's written. */
  const order = (body: string, inside: string[] = []): string[] =>
    [...body.matchAll(/[`'"]((?:https?:\/\/[^/`'"\s]+|\$?\{[^}]*\})?\/[^`'"\s]{1,160})[`'"]|\b(\w+)\s*\(/g)].flatMap((m) => (m[1] ? asked(m[1]) : helpers.has(m[2]) && !inside.includes(m[2]) && inside.length < 3 ? order(helpers.get(m[2])!, [...inside, m[2]]) : []));
  const calls = (body: string, inside: string[] = []): string[] =>
    [...body.matchAll(/\b(\w+)\s*\(/g)].flatMap((m) => [m[1], ...(helpers.has(m[1]) && !inside.includes(m[1]) && inside.length < 3 ? calls(helpers.get(m[1])!, [...inside, m[1]]) : [])]);
  return { bodies, order, calls };
}
