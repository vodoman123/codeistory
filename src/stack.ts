/**
 * What a project is built with, read from its own files rather than guessed: the test runner (package.json's test
 * script and dependencies, pytest config, Gradle, an Xcode project with test targets), the dev server's address
 * (an explicit --port in its scripts, else the framework's default), and which app is the main one.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Runner {
  name: string; // "Jest", "Vitest", "pytest", "Gradle", "XCTest"
  how: string; // the command that runs it
  root: string; // where
  installed: boolean | null; // null: can't tell without running it
}

const readJson = (p: string) => {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

/** Test runners, per folder with a package.json, a pytest config, a Gradle build or an Xcode project. */
export function testRunners(repo: string, dirs: string[] = [""]): Runner[] {
  const out: Runner[] = [];
  const seen = new Set<string>();
  const add = (r: Runner) => {
    const k = `${r.name}\t${r.root}`;
    if (!seen.has(k)) (seen.add(k), out.push(r));
  };
  // and the folders one level down with a build of their own (android/, engine/, ios/ beside a web app)
  let sub: string[] = [];
  try {
    sub = readdirSync(repo, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !/^(\.|node_modules$|build$|dist$|vendor$|Pods$)/.test(e.name))
      .map((e) => e.name)
      .filter((n) => ["package.json", "build.gradle", "build.gradle.kts", "pytest.ini", "pyproject.toml"].some((f) => existsSync(join(repo, n, f))));
  } catch {}
  for (const d of [...new Set(["", ...dirs, ...sub])]) {
    const at = join(repo, d);
    const pkg = readJson(join(at, "package.json"));
    if (pkg) {
      const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      const script = String(pkg.scripts?.test ?? "");
      const bin = (b: string) => existsSync(join(at, "node_modules", ".bin", b)) || existsSync(join(repo, "node_modules", ".bin", b));
      // the test script says which; the dependencies say which when it doesn't
      const byScript = /\bvitest\b/.test(script) ? "Vitest" : /\bjest\b/.test(script) ? "Jest" : /\bmocha\b/.test(script) ? "Mocha" : /\bplaywright\b/.test(script) ? "Playwright" : /\bnode\s+--test\b/.test(script) ? "node:test" : null;
      const byDeps = deps.vitest ? "Vitest" : deps.jest || deps["jest-expo"] ? "Jest" : deps.mocha ? "Mocha" : deps["@playwright/test"] ? "Playwright" : null;
      const name = byScript ?? byDeps;
      if (name) {
        const b = { Vitest: "vitest", Jest: "jest", Mocha: "mocha", Playwright: "playwright", "node:test": "node" }[name] as string;
        add({ name, how: script ? `npm test${d ? ` (in ${d})` : ""}` : `npx ${b}`, root: d || ".", installed: name === "node:test" ? true : bin(b) });
      }
    }
    if (["pytest.ini", "pyproject.toml", "setup.cfg", "tox.ini", "conftest.py"].some((f) => existsSync(join(at, f)) && (f !== "pyproject.toml" || /pytest/.test(readFileSync(join(at, f), "utf8"))) && (f !== "setup.cfg" || /pytest/.test(readFileSync(join(at, f), "utf8"))))) {
      add({ name: "pytest", how: "pytest", root: d || ".", installed: existsSync(join(at, ".venv")) || existsSync(join(repo, ".venv")) ? true : null });
    }
    if (["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"].some((f) => existsSync(join(at, f)))) {
      add({ name: "Gradle", how: existsSync(join(at, "gradlew")) ? "./gradlew test" : "gradle test", root: d || ".", installed: existsSync(join(at, "gradlew")) ? true : null });
    }
    let entries: string[] = [];
    try {
      entries = readdirSync(at);
    } catch {}
    const proj = entries.find((e) => e.endsWith(".xcodeproj") || e.endsWith(".xcworkspace"));
    if (proj && entries.some((e) => /Tests$/.test(e))) {
      add({ name: "XCTest", how: `xcodebuild test -scheme ${proj.replace(/\.(xcodeproj|xcworkspace)$/, "")} -resultBundlePath Run.xcresult`, root: d || ".", installed: null });
    }
  }
  return out;
}

const FRAMEWORK_PORTS: [RegExp, number, string][] = [
  [/^expo$|^expo-router$/, 8081, "Expo"],
  [/^next$/, 3000, "Next.js"],
  [/^nuxt$/, 3000, "Nuxt"],
  [/^@remix-run\/dev$/, 5173, "Remix"],
  [/^@sveltejs\/kit$/, 5173, "SvelteKit"],
  [/^astro$/, 4321, "Astro"],
  [/^@angular\/core$/, 4200, "Angular"],
  [/^react-scripts$/, 3000, "Create React App"],
  [/^vite$/, 5173, "Vite"],
  [/^gatsby$/, 8000, "Gatsby"],
];

/** The dev server's address for a folder: an explicit --port / -p / PORT= in its scripts, else its framework's default. */
export function devServer(repo: string, dir: string): { url: string; why: string } | null {
  const at = join(repo, dir);
  const pkg = readJson(join(at, "package.json"));
  if (pkg) {
    const scripts = Object.entries(pkg.scripts ?? {}).filter(([k]) => /^(dev|start|web|serve)$/.test(k));
    for (const [k, v] of scripts) {
      const m = /(?:--port[=\s]+|\s-p\s+|PORT=)(\d{2,5})/.exec(String(v));
      if (m) return { url: `http://localhost:${m[1]}`, why: `the "${k}" script sets port ${m[1]}` };
    }
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    for (const [re, port, name] of FRAMEWORK_PORTS) if (Object.keys(deps).some((d) => re.test(d))) return { url: `http://localhost:${port}`, why: `${name}'s default` };
    return null;
  }
  const has = (f: string) => existsSync(join(at, f));
  if (has("manage.py")) return { url: "http://localhost:8000", why: "Django's default" };
  const py = ["pyproject.toml", "requirements.txt"].map((f) => (has(f) ? readFileSync(join(at, f), "utf8") : "")).join("\n");
  if (/fastapi|uvicorn/i.test(py)) return { url: "http://localhost:8000", why: "uvicorn's default" };
  if (/\bflask\b/i.test(py)) return { url: "http://localhost:5000", why: "Flask's default" };
  if (has("Gemfile") && /rails/.test(readFileSync(join(at, "Gemfile"), "utf8"))) return { url: "http://localhost:3000", why: "Rails' default" };
  return null;
}

/** "XCTest and Gradle (android, engine)": one name per runner, with where when it's not the repo root. */
export function runnerText(runners: Runner[]): string {
  const by = new Map<string, string[]>();
  for (const r of runners) by.set(r.name, [...(by.get(r.name) ?? []), r.root]);
  const parts = [...by].map(([n, roots]) => (roots.every((x) => x === ".") ? n : `${n} (${roots.filter((x) => x !== ".").join(", ")}${roots.includes(".") ? ", root" : ""})`));
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0] ?? "";
}

export interface AppLine {
  label: string; // "notes" or "12 Supabase functions"
  names: string[];
}

/**
 * Apps as a person would list them: the main one first (most screens, then most code), and many small apps of
 * one kind (serverless functions in one folder) as one line.
 */
export function appLines(apps: { name: string; dir: string; files: number; functions: number }[], screensOf: (name: string) => number): AppLine[] {
  const groups = new Map<string, typeof apps>();
  for (const a of apps) {
    const parent = a.dir.includes("/") ? a.dir.slice(0, a.dir.lastIndexOf("/")) : "";
    const small = a.files <= 3 && !screensOf(a.name);
    const key = small && parent ? `group:${parent}` : `app:${a.name}`;
    groups.set(key, [...(groups.get(key) ?? []), a]);
  }
  const lines: (AppLine & { weight: [number, number] })[] = [];
  for (const [key, list] of groups) {
    if (key.startsWith("group:") && list.length >= 3) {
      const folder = key.slice(6);
      const kind = /supabase\/functions$/.test(folder) ? "Supabase functions" : /netlify\/functions$/.test(folder) ? "Netlify functions" : /(^|\/)api$/.test(folder) ? "API functions" : `apps in ${folder}/`;
      lines.push({ label: `${list.length} ${kind}`, names: list.map((a) => a.name), weight: [0, list.reduce((s, a) => s + a.functions, 0)] });
    } else for (const a of list) lines.push({ label: a.name, names: [a.name], weight: [screensOf(a.name), a.functions] });
  }
  return lines.sort((x, y) => y.weight[0] - x.weight[0] || y.weight[1] - x.weight[1]).map(({ label, names }) => ({ label, names }));
}
