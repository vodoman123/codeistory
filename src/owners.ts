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

export function load(repo: string): Rule[] {
  for (const loc of LOCATIONS) {
    const path = join(repo, loc);
    if (!existsSync(path)) continue;
    const rules: Rule[] = [];
    for (const raw of readFileSync(path, "utf8").split("\n")) {
      const line = raw.split("#")[0].trim();
      if (!line) continue;
      const [pattern, ...owners] = line.split(/\s+/);
      rules.push([patternToRegex(pattern), owners]);
    }
    return rules;
  }
  return [];
}

export function ownersFor(rules: Rule[], path: string): string[] {
  let found: string[] = [];
  for (const [rx, owners] of rules) if (rx.test(path)) found = owners;
  return found;
}
