/** What a test says, read from its text: where its body is, and whether it checks anything. */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DB } from "./store.ts";

/** Walk code, skipping comments and what's inside strings. Stops when `each` returns true; gives where it stopped. */
function scan(text: string, python: boolean, from: number, each: (code: string, at: number) => boolean | void): number | null {
  for (let i = from; i < text.length; ) {
    const two = text.slice(i, i + 2);
    const three = text.slice(i, i + 3);
    if (python ? text[i] === "#" : two === "//") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (!python && two === "/*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else if (three === '"""' || (python && three === "'''")) {
      const end = text.indexOf(three, i + 3);
      i = end < 0 ? text.length : end + 3;
      each('""', i);
    } else if (text[i] === '"' || text[i] === "'" || (text[i] === "`" && !python)) {
      const q = text[i++];
      while (i < text.length && text[i] !== q && (q === "`" || text[i] !== "\n")) i += text[i] === "\\" ? 2 : 1;
      i++;
      each('""', i);
    } else if (each(text[i], i)) return i;
    else i++;
  }
  return null;
}
/** Comments gone and strings emptied, so a word in either isn't taken for code. */
export function bare(text: string, python: boolean): string {
  let out = "";
  scan(text, python, 0, (c) => void (out += c));
  return out;
}

/** A test's own text, from the line (1-based) it starts on; null when its end can't be told. */
export function bodyOf(text: string, line: number, path: string): string | null {
  const lines = text.split("\n");
  if (path.endsWith(".py")) {
    const indent = /^\s*/.exec(lines[line - 1] ?? "")![0].length;
    let end = line;
    while (end < lines.length && (!lines[end].trim() || /^\s*/.exec(lines[end])![0].length > indent)) end++;
    return lines.slice(line - 1, end).join("\n").trimEnd();
  }
  const [open, close] = /\.(swift|kts?)$/.test(path) ? ["{", "}"] : ["(", ")"];
  const from = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
  let depth = 0;
  const end = scan(text, false, from, (c) => {
    if (c === open) depth++;
    else if (c === close && depth > 0) return --depth === 0;
  });
  return end === null ? null : text.slice(from, end + 1);
}

const CHECKS = /assert|expect|should|verif|check|ensure|raise|reject|throw|fail|snapshot|XCT|waitFor|\bt\.(is|not|true|false|truthy|falsy|equal|same|ok|deep\w*|like|plan)\b|\b(equal|deepEqual|strictEqual|deepStrictEqual|notEqual|ok|is|same)\s*\(/i;

/** Whether a test checks anything, itself or in a function it calls. When its end can't be told, it's taken to. */
export function hasCheck(repo: string, db: DB, file: string, line: number): boolean {
  let text = "";
  try {
    text = readFileSync(join(repo, file), "utf8");
  } catch {
    return false;
  }
  const python = file.endsWith(".py");
  const body = bodyOf(text, line, file);
  if (body === null) return true;
  const code = bare(body, python);
  // its own name isn't a check: def test_checks_the_total
  const inside = python || /\.(swift|kts?)$/.test(file) ? code.split("\n").slice(1).join("\n") + (/[:{=](.+)$/.exec(code.split("\n")[0])?.[1] ?? "") : code;
  if (CHECKS.test(inside)) return true;
  const called = [...new Set([...inside.matchAll(/([A-Za-z_]\w*)\s*\(/g)].map((m) => m[1]))].slice(0, 30);
  const named = db.prepare("SELECT f.path, f.start, f.end FROM functions f WHERE f.short = ? LIMIT 5");
  for (const name of called) {
    for (const f of named.all(name) as { path: string; start: number; end: number }[]) {
      // the app throwing or checking something isn't the test looking at it
      if (f.path !== file && !(db.prepare("SELECT is_test AS t FROM files WHERE path = ?").get(f.path) as { t: number } | undefined)?.t) continue;
      try {
        if (CHECKS.test(bare(readFileSync(join(repo, f.path), "utf8").split("\n").slice(f.start - 1, f.end).join("\n"), f.path.endsWith(".py")))) return true;
      } catch {}
    }
  }
  return false;
}

/** A test's text without its name or spacing: the same after a rename or a reformat. */
export const essence = (body: string) => body.replace(/^\s*(async\s+)?(def|func|fun)\s+[^(]+|^\s*(it|test)(\.\w+)?\(\s*(['"`])(\\.|(?!\5).)*\5/, "").replace(/\s+/g, "");
