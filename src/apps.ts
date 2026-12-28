/**
 * Apps and packages in a repository (#29).
 *
 * A picture of a whole monorepo explodes, so every visual view works on one app or package at a time. This
 * module finds them (npm/pnpm/yarn workspaces, lerna, Nx/Turbo project.json, Python packages with their own
 * pyproject.toml, then folder conventions) and maps each workspace package's name to its source entry, so
 * `import { x } from '@acme/ui'` links to real functions instead of resolving to nothing.
 *
 * Everything here reads the working tree. History replays use the same mapping, which is right for
 * packages that kept their names and approximate for ones that were renamed.
 */

import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { moduleKey } from "./links.ts";

export interface App {
  name: string;
  dir: string; // repo-relative, "" for the root
  kind: "app" | "library";
  lang: "ts" | "python" | "mixed";
  source: "workspace" | "nx" | "python" | "folder" | "root";
  dependsOn: string[]; // names of other workspace packages it depends on
  /** Command-line entries: package.json `bin`, Python console scripts. `module` is a source module key. */
  bins: { name: string; module: string | null; func?: string }[];
  /** The routing framework, from its dependencies: which files are screens and routes depends on it. */
  framework?: "next" | "expo" | "remix" | null;
}

export interface Workspace {
  apps: App[];
  /** package name → module key of its source entry; "name/sub" entries for subpath exports. */
  aliases: Map<string, string>;
}

const APP_DEPS = [
  "next", "expo", "react-native", "vite", "@remix-run/node", "@remix-run/react", "astro", "nuxt", "@sveltejs/kit",
  "express", "hono", "fastify", "koa", "@nestjs/core", "electron", "@angular/core",
];
const PY_APP_DEPS = ["fastapi", "flask", "django", "starlette", "typer", "click"];

const readJson = (path: string): any => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

/** Glob over folder paths: `*` = one segment, `**` = any depth. */
function globToRegex(glob: string): RegExp {
  let g = glob.replace(/^\.\//, "").replace(/\/+$/, "");
  let out = "";
  for (let i = 0; i < g.length; ) {
    if (g.startsWith("**", i)) {
      out += ".*";
      i += 2;
      if (g[i] === "/") i++;
    } else if (g[i] === "*") {
      out += "[^/]*";
      i++;
    } else {
      out += g[i].replace(/[.+?^${}()|[\]\\]/g, "\\$&");
      i++;
    }
  }
  return new RegExp(`^${out}$`);
}

/** The `packages:` list of pnpm-workspace.yaml, wherever it sits in the file. */
export function pnpmPatterns(yaml: string): string[] {
  const out: string[] = [];
  let inList = false;
  for (const raw of yaml.split("\n")) {
    const line = raw.replace(/#.*$/, "");
    if (/^packages:\s*$/.test(line)) {
      inList = true;
      continue;
    }
    if (!inList) continue;
    const item = /^\s+-\s+['"]?([^'"]+?)['"]?\s*$/.exec(line);
    if (item) out.push(item[1]);
    else if (/^\S/.test(line)) inList = false; // next top-level key
  }
  return out;
}

function workspacePatterns(repo: string): string[] {
  const patterns: string[] = [];
  const pkg = readJson(join(repo, "package.json"));
  const ws = pkg?.workspaces;
  if (Array.isArray(ws)) patterns.push(...ws);
  else if (Array.isArray(ws?.packages)) patterns.push(...ws.packages);
  if (existsSync(join(repo, "pnpm-workspace.yaml"))) patterns.push(...pnpmPatterns(readFileSync(join(repo, "pnpm-workspace.yaml"), "utf8")));
  const lerna = readJson(join(repo, "lerna.json"));
  if (Array.isArray(lerna?.packages)) patterns.push(...lerna.packages);
  return patterns;
}

function pyprojectName(text: string): string | null {
  const m = /^\[(?:project|tool\.poetry)\][^[]*?^name\s*=\s*["']([^"']+)["']/ms.exec(text);
  return m ? m[1] : null;
}

function isPyApp(text: string): boolean {
  if (/^\[(project\.scripts|tool\.poetry\.scripts)\]/m.test(text)) return true;
  return PY_APP_DEPS.some((d) => new RegExp(`["']${d}[\\[>=<~ "']`, "i").test(text));
}

function isJsApp(pkg: any): boolean {
  if (pkg?.bin) return true;
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  if (APP_DEPS.some((d) => d in (pkg?.dependencies ?? {}))) return true;
  return !!(pkg?.scripts?.start || (pkg?.scripts?.dev && Object.keys(deps).some((d) => APP_DEPS.includes(d))));
}

/** Map a package's published entry (often in dist/) to its source module key. */
function sourceEntry(dir: string, entry: string | undefined, keys: Set<string>): string | null {
  const cands: string[] = [];
  if (entry) {
    const e = posix.normalize(posix.join(dir, entry.replace(/^\.\//, "")));
    cands.push(e);
    // Published builds point into dist/, lib/, build/ or esm/; the source usually mirrors them under src/.
    const rel = e.slice(dir ? dir.length + 1 : 0);
    const m = /^(dist|lib|build|esm|cjs|out)\/(?:(?:esm|cjs|es|types)\/)?(.*)$/.exec(rel);
    if (m) cands.push(posix.join(dir, "src", m[2]), posix.join(dir, m[2]));
  }
  cands.push(posix.join(dir, "src", "index"), posix.join(dir, "index"), posix.join(dir, "src"));
  for (const c of cands) {
    const k = moduleKey(c.replace(/\.(d\.)?[cm]?[jt]sx?$/, ""));
    if (keys.has(k)) return k;
  }
  return null;
}

/** Pick the string an `exports` entry resolves to, preferring source, then types, then the default. */
function exportTarget(v: any): string | undefined {
  if (typeof v === "string") return v;
  if (!v || typeof v !== "object") return undefined;
  for (const k of ["source", "development", "types", "import", "default", "require", "node"]) {
    const t = exportTarget(v[k]);
    if (t) return t;
  }
  return undefined;
}

const depsOf = (pkg: any): Record<string, string> => ({ ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}), ...(pkg?.peerDependencies ?? {}) });

function frameworkOf(pkg: any): App["framework"] {
  const deps = depsOf(pkg);
  return "expo-router" in deps ? "expo" : "next" in deps ? "next" : ["@remix-run/react", "@remix-run/node", "react-router", "@react-router/dev", "remix-flat-routes"].some((d) => d in deps) ? "remix" : null;
}

/**
 * Find the apps and packages in a repo. `files` is the repo's file list (tracked + untracked, repo-relative);
 * `sourceKeys` are the module keys of its source files, used to map package names to source entries.
 */
export function detectApps(repo: string, files: string[], sourceKeys: Set<string>): Workspace {
  const apps: App[] = [];
  const aliases = new Map<string, string>();
  const dirsWith = (name: string) =>
    files.filter((f) => f === name || f.endsWith("/" + name)).map((f) => (f === name ? "" : f.slice(0, -name.length - 1)));
  const pkgDirs = dirsWith("package.json").filter((d) => !/(^|\/)node_modules(\/|$)/.test(d));

  // 1. JS workspaces (npm/yarn/pnpm/lerna), then Nx/Turbo project.json.
  const patterns = workspacePatterns(repo);
  const include = patterns.filter((p) => !p.startsWith("!")).map(globToRegex);
  const exclude = patterns.filter((p) => p.startsWith("!")).map((p) => globToRegex(p.slice(1)));
  const wsDirs = new Set(
    pkgDirs.filter((d) => {
      const rel = d || ".";
      return include.some((r) => r.test(rel)) && !exclude.some((r) => r.test(rel));
    }),
  );
  for (const d of dirsWith("project.json")) if (pkgDirs.includes(d) || d) wsDirs.add(d);

  const pkgs = new Map<string, any>();
  for (const d of [...wsDirs].sort()) {
    const pkg = readJson(join(repo, d, "package.json")) ?? readJson(join(repo, d, "project.json"));
    if (!pkg) continue;
    const name: string = pkg.name ?? (d || posix.basename(repo));
    pkgs.set(d, pkg);
    const binMap: Record<string, string> = typeof pkg.bin === "string" ? { [name.replace(/^@[^/]+\//, "")]: pkg.bin } : (pkg.bin ?? {});
    const bins = Object.entries(binMap).map(([b, path]) => ({ name: b, module: sourceEntry(d, path, sourceKeys) }));
    apps.push({ name, dir: d, kind: isJsApp(pkg) ? "app" : "library", lang: "ts", source: existsSync(join(repo, d, "project.json")) ? "nx" : "workspace", dependsOn: [], bins });

    // name → source entry, plus subpath exports ("@trpc/server/http")
    const main = exportTarget(pkg.exports?.["."] ?? (typeof pkg.exports === "string" ? pkg.exports : undefined)) ?? pkg.source ?? pkg.module ?? pkg.main ?? pkg.types;
    const root = sourceEntry(d, main, sourceKeys);
    if (root) aliases.set(name, root);
    if (pkg.exports && typeof pkg.exports === "object") {
      for (const [sub, v] of Object.entries(pkg.exports)) {
        if (sub === "." || !sub.startsWith("./") || sub.includes("*") || sub.endsWith(".json")) continue;
        const target = sourceEntry(d, exportTarget(v), sourceKeys) ?? sourceEntry(posix.join(d, sub.slice(2)), undefined, sourceKeys);
        if (target) aliases.set(`${name}/${sub.slice(2)}`, target);
      }
    }
  }
  const names = new Set(apps.map((a) => a.name));
  for (const a of apps) {
    const pkg = pkgs.get(a.dir);
    const deps = depsOf(pkg);
    a.dependsOn = Object.keys(deps).filter((n) => names.has(n) && n !== a.name).sort();
    a.framework = frameworkOf(pkg);
  }

  // 2. Python packages with their own pyproject.toml or setup.py.
  for (const d of [...new Set([...dirsWith("pyproject.toml"), ...dirsWith("setup.py")])].sort()) {
    if (apps.some((a) => a.dir === d)) continue;
    if (/(^|\/)(tests?|examples?|docs?|fixtures?)(\/|$)/.test(d)) continue;
    const text = existsSync(join(repo, d, "pyproject.toml")) ? readFileSync(join(repo, d, "pyproject.toml"), "utf8") : "";
    const hasPy = files.some((f) => f.endsWith(".py") && (d === "" || f.startsWith(d + "/")));
    if (!hasPy) continue;
    apps.push({ name: pyprojectName(text) ?? (d || posix.basename(repo)), dir: d, kind: isPyApp(text) ? "app" : "library", lang: "python", source: "python", dependsOn: [], bins: pyScripts(text, d, sourceKeys) });
  }

  // 3. Folder conventions, when nothing declared packages.
  if (!apps.length) {
    const groups = new Map<string, string[]>();
    for (const f of files) {
      const m = /^((?:apps|packages|services|libs)\/[^/]+|supabase\/functions\/[^/]+)\//.exec(f);
      if (m) groups.set(m[1], [...(groups.get(m[1]) ?? []), f]);
    }
    for (const [dir, fs] of [...groups].sort()) {
      if (!fs.some((f) => sourceKeys.has(moduleKey(f)))) continue;
      const shared = /\/_[^/]*$/.test(dir) || /^(packages|libs)\//.test(dir);
      apps.push({ name: dir, dir, kind: shared ? "library" : "app", lang: fs.some((f) => f.endsWith(".py")) ? "python" : "ts", source: "folder", dependsOn: [], bins: [] });
    }
  }

  // 4. Whatever source sits outside every package is the root app (a single-package repo is just this).
  const covered = (k: string) => apps.some((a) => a.dir && (k === a.dir || k.startsWith(a.dir + "/")));
  if (!apps.some((a) => a.dir === "") && [...sourceKeys].some((k) => !covered(k))) {
    const pkg = readJson(join(repo, "package.json"));
    apps.push({
      name: pkg?.name ?? posix.basename(repo),
      dir: "",
      kind: pkg && isJsApp(pkg) ? "app" : "app",
      lang: files.some((f) => f.endsWith(".py")) && files.some((f) => /\.[jt]sx?$/.test(f)) ? "mixed" : files.some((f) => f.endsWith(".py")) ? "python" : "ts",
      source: "root",
      framework: frameworkOf(pkg),
      dependsOn: [],
      bins: pkg?.bin
        ? Object.entries(typeof pkg.bin === "string" ? { [pkg.name ?? "cli"]: pkg.bin } : pkg.bin).map(([b, path]) => ({ name: b, module: sourceEntry("", path as string, sourceKeys) }))
        : [],
    });
  }
  apps.sort((a, b) => (a.dir === "" ? 1 : b.dir === "" ? -1 : a.dir.localeCompare(b.dir)));
  return { apps, aliases };
}

/** `[project.scripts]` / `[tool.poetry.scripts]`: `name = "pkg.mod:func"` → the module key and function. */
function pyScripts(text: string, dir: string, keys: Set<string>): App["bins"] {
  const out: App["bins"] = [];
  const section = /^\[(?:project\.scripts|tool\.poetry\.scripts)\]\s*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text);
  if (!section) return out;
  for (const m of section[1].matchAll(/^\s*["']?([\w.-]+)["']?\s*=\s*["']([\w.]+):([\w.]+)["']/gm)) {
    const mod = m[2].replaceAll(".", "/");
    const cands = [posix.join(dir, mod), posix.join(dir, "src", mod)].map(moduleKey);
    const hit = cands.find((c) => keys.has(c)) ?? [...keys].find((k) => k.endsWith("/" + mod)) ?? null;
    out.push({ name: m[1], module: hit, func: m[3].split(".").at(-1) });
  }
  return out;
}

/** The app a path belongs to: the deepest app folder containing it, else the root app. */
export function appOf(apps: App[], path: string): App | undefined {
  let best: App | undefined;
  for (const a of apps) {
    if (a.dir === "" ? !best : path === a.dir || path.startsWith(a.dir + "/")) {
      if (!best || a.dir.length > best.dir.length) best = a;
    }
  }
  return best;
}

/** Folders an app needs: its own, plus the workspace packages it depends on, transitively. */
export function scopeDirs(apps: App[], name: string): string[] | null {
  const byName = new Map(apps.map((a) => [a.name, a]));
  const start = byName.get(name) ?? apps.find((a) => a.dir === name);
  if (!start) return null;
  const seen = new Set<App>();
  const visit = (a: App) => {
    if (seen.has(a)) return;
    seen.add(a);
    for (const d of a.dependsOn) if (byName.has(d)) visit(byName.get(d)!);
  };
  visit(start);
  return [...seen].map((a) => a.dir);
}

/** Paths in an app (not its dependencies), excluding nested apps inside it. */
export function inApp(apps: App[], app: App, path: string): boolean {
  return appOf(apps, path) === app;
}

const memo = new Map<string, Workspace>();

/** The workspace of the repo's working tree, computed once per process. */
export function loadWorkspace(repo: string, files: string[], isSource: (p: string) => boolean): Workspace {
  const hit = memo.get(repo);
  if (hit) return hit;
  const keys = new Set(files.filter(isSource).map(moduleKey));
  const ws = detectApps(repo, files, keys);
  memo.set(repo, ws);
  return ws;
}
