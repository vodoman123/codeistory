/**
 * Read line coverage from LCOV, Cobertura and JaCoCo reports (Kover writes JaCoCo's format).
 *
 * Result: path → (line → hits). Only lines the report lists as executable appear, so a
 * missing line means "not executable", not "missed".
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";

export type Coverage = Map<string, Map<number, number>>;

export const DEFAULT_REPORTS = [
  "coverage/lcov.info",
  "lcov.info",
  "coverage.xml",
  "coverage/cobertura-coverage.xml",
  "cobertura.xml",
];

// where Gradle and Maven put theirs, in the repo and in each module
const JVM_REPORTS = ["build/reports/jacoco/test/jacocoTestReport.xml", "build/reports/kover/report.xml", "target/site/jacoco/jacoco.xml"];

/** The reports that are there. `files`: the repo's files, to know where its modules are. */
export function findReports(repo: string, files: Iterable<string> = []): string[] {
  const modules = new Set([""]);
  for (const f of files) if (/(?:^|\/)(?:build\.gradle(?:\.kts)?|pom\.xml)$/.test(f)) modules.add(f.slice(0, f.lastIndexOf("/") + 1));
  const jvm = [...modules].sort().flatMap((m) => JVM_REPORTS.map((r) => m + r));
  return [...DEFAULT_REPORTS, ...jvm].map((p) => join(repo, p)).filter((p) => existsSync(p));
}

function relativize(path: string, repo: string, known: Set<string>): string | null {
  path = path.replaceAll("\\", "/");
  if (isAbsolute(path)) path = relative(repo, path);
  while (path.startsWith("./")) path = path.slice(2);
  if (known.has(path)) return path;
  // Reports often hold paths relative to a sub-package; match on suffix.
  for (const k of known) if (k.endsWith("/" + path) || path.endsWith("/" + k)) return k;
  return null;
}

function add(result: Coverage, path: string, line: number, hits: number) {
  let lines = result.get(path);
  if (!lines) result.set(path, (lines = new Map()));
  lines.set(line, (lines.get(line) ?? 0) + hits);
}

export function readLcov(text: string, repo: string, known: Set<string>): Coverage {
  const result: Coverage = new Map();
  let current: string | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      current = relativize(line.slice(3), repo, known);
      if (current && !result.has(current)) result.set(current, new Map());
    } else if (line.startsWith("DA:") && current) {
      const [n, hits] = line.slice(3).split(",");
      const ln = Number.parseInt(n, 10);
      const h = Math.trunc(Number(hits));
      if (Number.isFinite(ln) && Number.isFinite(h)) add(result, current, ln, h);
    } else if (line === "end_of_record") {
      current = null;
    }
  }
  return result;
}

const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];

/** Cobertura is regular enough that a tag scan beats pulling in an XML parser. */
export function readCobertura(xml: string, repo: string, known: Set<string>): Coverage {
  const result: Coverage = new Map();
  const sources = [...xml.matchAll(/<source>([^<]*)<\/source>/g)].map((m) => m[1].trim());
  const classRe = /<class\b[^>]*>([\s\S]*?)<\/class>/g;
  for (const m of xml.matchAll(classRe)) {
    const open = m[0].slice(0, m[0].indexOf(">") + 1);
    const filename = attr(open, "filename") ?? "";
    let rel: string | null = null;
    for (const src of sources.length ? sources : [""]) {
      rel = relativize(src ? join(src, filename) : filename, repo, known);
      if (rel) break;
    }
    rel ??= relativize(filename, repo, known);
    if (!rel) continue;
    if (!result.has(rel)) result.set(rel, new Map());
    for (const l of m[1].matchAll(/<line\b[^>]*>/g)) {
      const n = Number(attr(l[0], "number"));
      const h = Number(attr(l[0], "hits") ?? "0");
      if (Number.isFinite(n) && Number.isFinite(h)) add(result, rel, n, h);
    }
  }
  return result;
}

const isJacoco = (xml: string) => /<report\b/.test(xml.slice(0, 2000)) && /<sourcefile\b/.test(xml);

interface JacocoLine {
  line: number;
  hits: number; // 1 or 0: JaCoCo says whether a line ran, not how often
  missed: number; // branch outcomes
  covered: number;
}

/** JaCoCo and Kover name a file by its package and file name, without the source folder. */
function* readJacoco(xml: string, known: Set<string>): Generator<[string, JacocoLine[]]> {
  const byName = new Map<string, string[]>();
  for (const k of known) if (/\.(?:kts?|java)$/.test(k)) byName.set(basename(k), [...(byName.get(basename(k)) ?? []), k]);
  for (const p of xml.matchAll(/<package\b[^>]*?(?<!\/)>([\s\S]*?)<\/package>/g)) {
    const pkg = attr(p[0].slice(0, p[0].indexOf(">") + 1), "name") ?? "";
    for (const f of p[1].matchAll(/<sourcefile\b[^>]*?(?<!\/)>([\s\S]*?)<\/sourcefile>/g)) {
      const name = attr(f[0].slice(0, f[0].indexOf(">") + 1), "name") ?? "";
      const all = byName.get(name) ?? [];
      const inPackage = all.filter((k) => `/${k}`.endsWith(`/${pkg ? `${pkg}/` : ""}${name}`));
      // Kotlin lets a file leave out its package's folders: then the name decides, if only one file has it
      const path = pkg && inPackage.length === 1 ? inPackage[0] : all.length === 1 ? all[0] : null;
      if (!path) continue;
      const num = (tag: string, a: string) => Number(attr(tag, a) ?? "0");
      yield [path, [...f[1].matchAll(/<line\b[^>]*>/g)].map(([t]) => ({ line: num(t, "nr"), hits: num(t, "ci") > 0 ? 1 : 0, missed: num(t, "mb"), covered: num(t, "cb") }))];
    }
  }
}

export function readReport(report: string, repo: string, known: Set<string>): Coverage {
  const text = readFileSync(report, "utf8");
  if (isJacoco(text)) {
    const result: Coverage = new Map();
    for (const [path, lines] of readJacoco(text, known)) for (const l of lines) add(result, path, l.line, l.hits);
    return result;
  }
  return text.trimStart().startsWith("<") ? readCobertura(text, repo, known) : readLcov(text, repo, known);
}

// ---------------------------------------------------------------- branches (#33)

/** Per line: how often each branch outcome ran (LCOV), or just covered/total (Cobertura, JaCoCo: arms unknown). */
export interface BranchLine {
  arms: number[] | null; // LCOV BRDA order: for an if, [then, else]
  covered: number;
  total: number;
}
export type Branches = Map<string, Map<number, BranchLine>>;

function addBranch(out: Branches, path: string, line: number, f: (b: BranchLine) => void) {
  let m = out.get(path);
  if (!m) out.set(path, (m = new Map()));
  let b = m.get(line);
  if (!b) m.set(line, (b = { arms: null, covered: 0, total: 0 }));
  f(b);
}

/** Branch outcomes from an LCOV (`BRDA:line,block,branch,taken`) or Cobertura (`condition-coverage`) report. */
export function readBranches(report: string, repo: string, known: Set<string>): Branches {
  const text = readFileSync(report, "utf8");
  const out: Branches = new Map();
  if (isJacoco(text)) {
    for (const [path, lines] of readJacoco(text, known))
      for (const l of lines)
        if (l.missed + l.covered)
          addBranch(out, path, l.line, (b) => {
            b.covered += l.covered;
            b.total += l.missed + l.covered;
          });
    return out;
  }
  if (!text.trimStart().startsWith("<")) {
    let current: string | null = null;
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (line.startsWith("SF:")) current = relativize(line.slice(3), repo, known);
      else if (line === "end_of_record") current = null;
      else if (line.startsWith("BRDA:") && current) {
        const [ln, , , taken] = line.slice(5).split(",");
        const n = Number.parseInt(ln, 10);
        const hits = taken === "-" ? 0 : Number(taken);
        if (!Number.isFinite(n)) continue;
        addBranch(out, current, n, (b) => {
          b.arms = [...(b.arms ?? []), hits];
          b.total++;
          if (hits > 0) b.covered++;
        });
      }
    }
    return out;
  }
  const sources = [...text.matchAll(/<source>([^<]*)<\/source>/g)].map((m) => m[1].trim());
  for (const m of text.matchAll(/<class\b[^>]*>([\s\S]*?)<\/class>/g)) {
    const open = m[0].slice(0, m[0].indexOf(">") + 1);
    const filename = attr(open, "filename") ?? "";
    let rel: string | null = null;
    for (const src of sources.length ? sources : [""]) {
      rel = relativize(src ? join(src, filename) : filename, repo, known);
      if (rel) break;
    }
    rel ??= relativize(filename, repo, known);
    if (!rel) continue;
    for (const l of m[1].matchAll(/<line\b[^>]*>/g)) {
      if (attr(l[0], "branch") !== "true") continue;
      const cc = /\((\d+)\/(\d+)\)/.exec(attr(l[0], "condition-coverage") ?? "");
      const n = Number(attr(l[0], "number"));
      if (!cc || !Number.isFinite(n)) continue;
      addBranch(out, rel, n, (b) => {
        b.covered += Number(cc[1]);
        b.total += Number(cc[2]);
      });
    }
  }
  return out;
}
