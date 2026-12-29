/**
 * Whether an app can be clicked through without touching anything real.
 *
 * Opening a page reads; a journey signs up, orders and deletes. So before one is run, the settings the app would start
 * with are read (its .env files, and what the shell passes on), and any that reaches outside this computer stops it:
 * a database's address, a service's key. Each needs a demo value under "compare": { "env": { "NAME": "…" } }, or a
 * person's word that it's safe as it is, under "allowed". Names and hosts are said, never a value.
 *
 * What the code itself reaches, with no setting for it, can't be seen here. In the browser, anything sent to another
 * host is stopped (src/journeys.ts).
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import * as gitlog from "./gitlog.ts";
import { CONFIG_FILE, isLocal, type ShotsConfig } from "./shots.ts";
import { UserError } from "./store.ts";

export interface Outside {
  name: string;
  where: string; // the file it's set in, or "the shell"
  host: string | null; // what it points at, when it's an address
}

const EXAMPLE = /\.(example|sample|template|dist|defaults?)$/i;
/** Settings files a dev server may read, up to two folders down. */
export function envFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, deep: number) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (/^\.env(\.|$)/.test(e.name) && !EXAMPLE.test(e.name) && existsSync(p) && statSync(p).isFile()) out.push(relative(dir, p));
      else if (e.isDirectory() && deep < 2 && !e.name.startsWith(".") && e.name !== "node_modules") walk(p, deep + 1);
    }
  };
  walk(dir, 0);
  return out.sort();
}
/** NAME=value lines. */
export function readEnv(text: string): [string, string][] {
  return text.split("\n").flatMap((l): [string, string][] => {
    const m = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*)$/.exec(l);
    if (!m) return [];
    const q = /^(["'`])([\s\S]*?)\1/.exec(m[2]);
    return [[m[1], q ? q[2] : /^["'`]/.test(m[2]) ? m[2].slice(1) : m[2].replace(/\s+#.*$/, "").trim()]];
  });
}

// what the app signs its own sessions with: it opens nothing elsewhere
const ITS_OWN = /^(NEXTAUTH|AUTH|SESSION|COOKIE|JWT|CSRF|APP|ENCRYPTION|SIGNING|DJANGO|FLASK|RAILS)?_?SECRET(_KEY(_BASE)?)?$|^(SESSION|COOKIE|JWT|ENCRYPTION|SIGNING)_KEY$|^(APP|DJANGO)_KEY$/;
const OPENS = /(^|_)(API_?KEY|KEY|SECRET|TOKEN|PASS|PASSWORD|CREDENTIALS?|DSN|PROJECT_ID|CLIENT_EMAIL|ACCOUNT_SID|CONNECTION_STRING)(_|$)/;
const PLACE = /(^|_)(HOST|HOSTNAME|SERVER|ENDPOINT|DOMAIN)$/;
const PUBLIC = /^(NEXT_PUBLIC|EXPO_PUBLIC|REACT_APP|NUXT_PUBLIC|VITE|PUBLIC)_/;

/** The host an address points at, or null when it isn't an address. An unreadable one is no host here. */
function hostIn(value: string): string | null {
  const m = /^[a-z][\w+.-]*:\/\/(?:[^/?#]*@)?(\[[^\]]+\]|[^:/?#,]*)/i.exec(value);
  return m && !/^file:/i.test(value) ? m[1] : null;
}
const local = (host: string) => host === "" || isLocal(`http://${host}`);
function reaches(name: string, value: string, given: boolean): { host: string | null } | null {
  if (!value.trim()) return null;
  const host = hostIn(value.trim());
  if (host !== null) return local(host) ? null : { host };
  if (/^(file:|\.{0,2}\/)/.test(value)) return null;
  if (PLACE.test(name)) return local(value.replace(/:\d+$/, "")) ? null : { host: value.replace(/:\d+$/, "") };
  // a demo value written in the repo is no real key
  return !given && OPENS.test(name.toUpperCase()) && !ITS_OWN.test(name.toUpperCase().replace(PUBLIC, "")) ? { host: null } : null;
}

/** The names of settings the code reads. */
function readByCode(repo: string): Set<string> {
  const said = gitlog.tryGit(repo, ["grep", "-hoE", String.raw`(process\.env|import\.meta\.env)(\.|\[["'])[A-Za-z_][A-Za-z0-9_]*|(getenv|environ\.get|environ|ENV\.fetch|ENV|env)[(\[]["'][A-Za-z_][A-Za-z0-9_]*`, "--", ".", ":!*.md"]) ?? "";
  return new Set(said.split("\n").flatMap((l) => /([A-Za-z_]\w*)$/.exec(l)?.[1] ?? []));
}

/** The settings this app would start with that reach outside this computer, and that nobody has given a demo value or allowed. */
export function outside(repo: string, cfg: ShotsConfig, env: Record<string, string | undefined> = process.env): Outside[] {
  const how = cfg.compare ?? {};
  const set = new Map<string, { value: string; where: string; given?: boolean }>();
  const all: { name: string; value: string; where: string }[] = envFiles(repo).flatMap((f) => readEnv(readFileSync(join(repo, f), "utf8")).map(([name, value]) => ({ name, value, where: f })));
  const names = new Set([...readByCode(repo), ...all.map((x) => x.name)]);
  // what the config signs in to the app itself with
  const { compare: _, ...rest } = cfg;
  const signsIn = new Set([...JSON.stringify(rest).matchAll(/"\$(\w+)"/g)].map((m) => m[1]));
  const out = new Map<string, Outside>();
  const look = (name: string, value: string, where: string, given = false) => {
    if (out.has(name) || signsIn.has(name) || how.allowed?.includes(name)) return;
    const r = reaches(name, value, given);
    if (r) out.set(name, { name, where, host: r.host });
  };
  for (const [name, value] of Object.entries(how.env ?? {})) {
    look(name, value, CONFIG_FILE, true);
    set.set(name, { value, where: CONFIG_FILE });
  }
  // the shell's comes before a file's; which file wins differs, so each is looked at
  for (const n of names) if (!set.has(n) && env[n] !== undefined) look(n, env[n]!, "the shell"), set.set(n, { value: env[n]!, where: "the shell" });
  for (const x of all) if (!set.has(x.name)) look(x.name, x.value, x.where);
  return [...out.values()];
}

/** Settings by the service they're for: one line each. */
export function outsideLines(all: Outside[]): string[] {
  const by = new Map<string, Outside[]>();
  for (const o of all) {
    const key = o.name.toUpperCase().replace(PUBLIC, "").split("_")[0];
    by.set(key, [...(by.get(key) ?? []), o]);
  }
  return [...by.values()].map((os) => {
    const hosts = [...new Set(os.map((o) => o.host).filter(Boolean))];
    return `${os.map((o) => o.name).join(", ")} (${[...new Set(os.map((o) => o.where))].join(", ")})${hosts.length ? `: ${hosts.join(", ")}` : ""}`;
  });
}

/** Stop here rather than click through an app that could change something real. */
export function onlyDemo(repo: string, cfg: ShotsConfig, env?: Record<string, string | undefined>) {
  const all = outside(repo, cfg, env);
  if (!all.length) return;
  throw new UserError(
    [
      "Not started: these settings reach outside this computer, so clicking through the app could change real data or send real messages.",
      ...outsideLines(all).map((l) => `  ${l}`),
      `Give each a demo value under "compare": { "env": { "NAME": "…" } } in ${CONFIG_FILE}: a local database, an emulator, or "" to go without.`,
      `One that's safe as it is can go under "allowed": ["NAME"]. Only the person whose service it is can say so.`,
    ].join("\n"),
  );
}
