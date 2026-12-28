/** What a test says, read from its text: where its body is, and whether it checks anything. */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DB } from "./store.ts";

/** Walk code, skipping comments and what's inside strings. Stops when `each` returns true; gives where it stopped. */
function scan(text: string, python: boolean, from: number, each: (code: string, at: number) => boolean | void): number | null {
  let last = ""; // the code before this, for telling a regular expression from a division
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
      last = "s";
    } else {
      if (!python && text[i] === "/" && (/(^|[(,=:[!&|?{};+\-*%<>~])$/.test(last) || /\b(return|typeof|case|in|of|await|yield) ?$/.test(last))) {
        // /can't \(/ holds quotes and brackets that aren't code's
        const re = /^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/[a-z]*/.exec(text.slice(i, i + 2000));
        if (re) {
          for (let j = 0; j < re[0].length; j++) if (!/["'`()[\]{}]/.test(re[0][j])) each(re[0][j], i + j);
          i += re[0].length;
          last = "s";
          continue;
        }
      }
      if (each(text[i], i)) return i;
      if (/\S/.test(text[i])) last = (last + text[i]).slice(-8);
      else if (/\w$/.test(last)) last += " ";
      i++;
    }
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

/**
 * When everything a JavaScript, TypeScript or Python test checks is inside a loop over something worked out as it runs,
 * the test passes without checking anything if there's nothing to go over. Gives what it goes over; null when a check
 * stands outside one, when the list is written out, or when it can't be told.
 */
export function onlyInLoop(repo: string, file: string, line: number): string | null {
  if (!/\.([cm]?[jt]sx?|py)$/.test(file)) return null;
  let text = "";
  try {
    text = readFileSync(join(repo, file), "utf8");
  } catch {
    return null;
  }
  // the same text says the same thing: asked again for every look at the requirements
  const key = `${file}\t${line}`;
  const had = loops.get(key);
  if (had?.text === text) return had.over;
  const over = loopIn(text, file, line);
  if (loops.size > 5000) loops.clear();
  loops.set(key, { text, over });
  return over;
}
const loops = new Map<string, { text: string; over: string | null }>();
function loopIn(text: string, file: string, line: number): string | null {
  const python = file.endsWith(".py");
  const body = bodyOf(text, line, file);
  if (body === null) return null;
  const code = bare(body, python);
  const whole = bare(text, python);
  // a list written out in the file always has something in it
  const literal = (over: string) => /^[[(]\s*[^\])\s]/.test(over) || (/^\w+$/.test(over) && new RegExp(`\\b${over}\\b[^=\\n]{0,80}=\\s*(?:Object\\.freeze\\()?[[({]\\s*[^\\])}\\s]`).test(whole)) || /^(Object\.(entries|keys|values)\()?[{[]/.test(over) || /^(range|Array\.from|Array)\b/.test(over) || listFrom(over);
  // or one a helper in the file writes out: const at = (r) => [open(r, 1), open(r, 2)]
  const listFrom = (o: string) => {
    const name = /^(?:await\s+)?(\w+)\(/.exec(o)?.[1];
    return !!name && new RegExp(`\\b${name}\\s*=\\s*(?:async\\s*)?(?:\\([^()]*\\)|\\w+)\\s*=>\\s*\\[\\s*[^\\]\\s]`).test(whole);
  };
  let rest = code;
  let over: string | null = null;
  const loop = python ? /^([ \t]*)for\s+[^\n]+?\s+in\s+([^\n]+?):[ \t]*$/m : /\bfor\s*(?:await\s*)?\(\s*(?:const|let|var)\s+[^;()]*?\s+of\s+|([\w.()[\]]+)\.forEach\(/;
  for (let m = loop.exec(rest), n = 0; m && n < 50; m = loop.exec(rest), n++) {
    let end: number;
    let list: string;
    if (python) {
      list = m[2].trim();
      const after = rest.slice(m.index + m[0].length + 1).split("\n");
      const k = after.findIndex((l) => l.trim() && /^[ \t]*/.exec(l)![0].length <= m![1].length);
      end = m.index + m[0].length + 1 + (k < 0 ? after : after.slice(0, k)).join("\n").length;
    } else {
      const open = m[1] ? m.index + m[0].length - 1 : rest.indexOf("(", m.index);
      const shut = close(rest, open);
      if (shut < 0) return null;
      list = m[1] ?? rest.slice(m.index + m[0].length, shut).trim();
      end = shut + 1;
      if (!m[1]) {
        const b = /^\s*\{/.exec(rest.slice(end));
        if (b) end = close(rest, end + b[0].length - 1) + 1;
        else end += /^[^;\n]*(?:\n(?=\s*[.)])[^;\n]*)*;?/.exec(rest.slice(end))![0].length;
        if (end <= shut) return null;
      }
    }
    const inside = rest.slice(m.index, end);
    if (literal(list)) rest = `${rest.slice(0, m.index)}${CHECKS.test(inside) ? " assert " : ""}${rest.slice(end)}`;
    else {
      if (CHECKS.test(inside)) over ??= list.replace(/\s+/g, " ").slice(0, 60);
      rest = rest.slice(0, m.index) + rest.slice(end);
    }
  }
  return over && !CHECKS.test(rest.split("\n").slice(python ? 1 : 0).join("\n")) ? over : null;
}
/** Where the bracket at `from` closes; -1 when it doesn't. */
function close(code: string, from: number): number {
  const pairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
  let depth = 0;
  for (let i = from; i < code.length; i++) {
    if (code[i] === code[from]) depth++;
    else if (code[i] === pairs[code[from]] && --depth === 0) return i;
  }
  return -1;
}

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
