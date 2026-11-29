/** CODEOWNERS parsing. Last matching rule wins, as on GitHub. */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const LOCATIONS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"];

export type Rule = [RegExp, string[]];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function patternToRegex(pattern: string): RegExp {
  const anchored = pattern.startsWith("/") || pattern.replace(/\/+$/, "").includes("/");
  const p = pattern.replace(/^\/+|\/+$/g, "");
  let out = "";
  for (let i = 0; i < p.length; ) {
    if (p.startsWith("**", i)) {
      out += ".*";
      i += 2;
      if (p[i] === "/") i++;
    } else if (p[i] === "*") {
      out += "[^/]*";
      i++;
    } else if (p[i] === "?") {
      out += "[^/]";
      i++;
    } else {
      out += escape(p[i]);
      i++;
    }
  }
  // A pattern matches the path itself or anything under it.
  return new RegExp((anchored ? "^" : "(^|.*/)") + out + "(/.*)?$");
}

export function parseRules(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.split("#")[0].trim();
    if (!line) continue;
    const [pattern, ...owners] = line.split(/\s+/);
    rules.push([patternToRegex(pattern), owners]);
  }
  return rules;
}

/** CODEOWNERS from the working tree, or from a commit when `read` fetches files at that commit. */
export function load(repo: string, read?: (path: string) => string | null): Rule[] {
  for (const loc of LOCATIONS) {
    const text = read ? read(loc) : existsSync(join(repo, loc)) ? readFileSync(join(repo, loc), "utf8") : null;
    if (text !== null) return parseRules(text);
  }
  return [];
}

export function ownersFor(rules: Rule[], path: string): string[] {
  let found: string[] = [];
  for (const [rx, owners] of rules) if (rx.test(path)) found = owners;
  return found;
}
