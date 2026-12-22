/**
 * Screenshots a project's UI tests already saved (XCUITest, Espresso/Compose tests, Playwright, Maestro…),
 * attached to the screens they show: `cis shots --from <folder>`. Native apps can't be screenshotted by a
 * browser, and many web apps already have better screenshots from their own tests.
 *
 * Matching never guesses. A file is attached when its name starts with exactly one screen's name, after platform
 * words and numbers, ignoring case and separators (`shop_locked.png` → Shop; `android-1-room.png` → Room;
 * `PlayersSheet-2.png` → Players sheet), the longest name winning when one contains another. A name that only
 * mentions a screen later (`quiz_Prompt-Players.png`, a board listing its parts) isn't a picture of it. A platform
 * word in the file's path keeps it to that platform's screens (android → Kotlin, ios/iphone/ipad/tvos → Swift). Everything else is reported as
 * unmatched, grouped, with the config line that would map it: codeistory.shots.json `"map": { "<glob>": "<screen>" }`.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, join, relative, resolve } from "node:path";
import { loadConfig, loadShots, saveShots, SHOTS_DIR, type Shot } from "./shots.ts";
import { UserError, type DB } from "./store.ts";

const IMAGE = /\.(png|jpe?g)$/i;
const MAX_FILES = 20_000;

export interface ImportResult {
  files: number; // images found (newest copy of each name)
  attached: { screen: string; path: string; files: string[] }[];
  unmatched: { pattern: string; count: number; examples: string[]; why: string }[];
  ambiguous: number;
}

/** Words of a name: "android-tv-1-home" → android tv 1 home; "PlayersSheet" → players sheet. */
export const wordsOf = (s: string) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

// words a screenshot's name may start with before the screen's name: a platform, a step number, a suite
const LEAD = /^(\d+|android|ios|iphone|ipad|tv|tvos|mac|macos|phone|tablet|web|mobile|desktop|e2e|ui|test|tests|screen|screenshot|shot|snapshot|light|dark)$/;
const startsWith = (hay: string[], needle: string[]) => {
  let i = 0;
  while (i < hay.length && LEAD.test(hay[i]) && !(needle[0] === hay[i] && needle.every((w, j) => hay[i + j] === w))) i++;
  return needle.length > 0 && needle.every((w, j) => hay[i + j] === w);
};

const contains = (hay: string[], needle: string[]) => {
  if (!needle.length || needle.length > hay.length) return false;
  for (let i = 0; i + needle.length <= hay.length; i++) if (needle.every((w, j) => hay[i + j] === w)) return true;
  return false;
};

/** A glob over a file's name or its path under the folder: * is any run of characters, ? one. */
const globRe = (g: string) => new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i");

const PLATFORM: [RegExp, RegExp][] = [
  [/(^|[^a-z])(android|kotlin|compose|espresso)([^a-z]|$)/i, /\.kts?$/],
  [/(^|[^a-z])(ios|iphone|ipad|tvos|macos|swift|xcuitest|xcui)([^a-z]|$)/i, /\.swift$/],
];

function walk(dir: string, out: { path: string; at: number }[]) {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) {
    if (out.length >= MAX_FILES) return;
    const p = join(dir, n);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (!/\.xcresult$/.test(n) && n !== "node_modules" && !n.startsWith(".")) walk(p, out);
    } else if (IMAGE.test(n)) out.push({ path: p, at: st.mtimeMs });
  }
}

interface Screen {
  app: string;
  label: string;
  path: string;
  name: string; // "Players sheet"
  words: string[];
}

export function importShots(repo: string, db: DB, folders: string[]): ImportResult {
  if (!folders.length) throw new UserError("say where the screenshots are: cis shots --from <folder>");
  const cfg = loadConfig(repo) ?? {};
  const screens: Screen[] = (db.prepare("SELECT app, label, path FROM entries WHERE kind = 'screen'").all() as { app: string; label: string; path: string }[]).map((e) => {
    // "screen Room (Android)" is matched as Room; its platform only decides between same-named screens
    const name = e.label.replace(/^(screen|app|activity|application) /, "").replace(/ \([^)]*\)$/, "");
    return { ...e, name, words: wordsOf(name) };
  });
  if (!screens.length) throw new UserError("no screens in the index yet: run `cis index` (screens come from routes, SwiftUI views and Compose screens)");

  // the newest copy of each file name
  const found: { path: string; at: number; rel: string }[] = [];
  for (const f of folders) {
    const root = resolve(f);
    if (!existsSync(root)) throw new UserError(`no folder ${f}`);
    const list: { path: string; at: number }[] = [];
    walk(root, list);
    for (const x of list) found.push({ ...x, rel: relative(root, x.path) });
  }
  const newest = new Map<string, (typeof found)[number]>();
  for (const x of found) {
    const k = basename(x.path).toLowerCase();
    const prev = newest.get(k);
    if (!prev || prev.at < x.at) newest.set(k, x);
  }

  const maps = Object.entries(cfg.map ?? {}).map(([g, target]) => ({ re: globRe(g), target }));
  const byScreen = new Map<Screen, (typeof found)[number][]>();
  const miss = new Map<string, { count: number; examples: string[]; why: string }>();
  let ambiguous = 0;
  const pick = (cands: Screen[], file: string) => {
    const plat = PLATFORM.find(([word]) => word.test(file));
    return plat ? cands.filter((s) => plat[1].test(s.path)) : cands;
  };
  for (const x of newest.values()) {
    const name = basename(x.path).replace(IMAGE, "");
    let hits: Screen[] = [];
    let why = "";
    const m = maps.find((mp) => mp.re.test(basename(x.path)) || mp.re.test(x.rel));
    if (m) {
      const [label, where] = m.target.split(/\s*@\s*/);
      hits = screens.filter((s) => s.name.toLowerCase() === label.toLowerCase() || s.label.toLowerCase() === label.toLowerCase()).filter((s) => !where || s.path.includes(where));
      hits = pick(hits, x.rel);
      if (!hits.length) why = `the map names "${m.target}", which isn't a screen`;
    } else {
      const fw = wordsOf(name);
      let cands = screens.filter((s) => startsWith(fw, s.words));
      // the longest name wins when it contains the others: "players sheet" over "players"
      cands = cands.filter((c) => !cands.some((o) => o.words.length > c.words.length && contains(o.words, c.words)));
      const names = new Set(cands.map((c) => c.name.toLowerCase()));
      if (names.size > 1) why = `names ${[...names].join(" and ")}`;
      else {
        hits = pick(cands, x.rel);
        if (cands.length && !hits.length) why = `"${cands[0].name}" is a screen, but not on the platform its path names`;
        else if (cands.length && hits.length !== 1) why = `"${cands[0].name}" is a screen in ${hits.length} places; say which with "${cands[0].name} @ <path part>"`;
        else if (!cands.length) why = "names no screen";
      }
    }
    if (hits.length === 1) {
      const list = byScreen.get(hits[0]) ?? [];
      list.push(x);
      byScreen.set(hits[0], list);
    } else {
      if (why.startsWith("names ") || why.includes("places")) ambiguous++;
      const pattern = patternOf(name) + x.path.slice(x.path.lastIndexOf("."));
      const g = miss.get(pattern) ?? { count: 0, examples: [], why };
      g.count++;
      if (g.examples.length < 3) g.examples.push(basename(x.path));
      miss.set(pattern, g);
    }
  }

  // copy (never move) into .codeistory/shots/tests, and merge into the manifest
  const dir = join(repo, SHOTS_DIR, "tests");
  mkdirSync(dir, { recursive: true });
  const existing = loadShots(repo);
  const out: Shot[] = [];
  const attached: ImportResult["attached"] = [];
  for (const [s, files] of byScreen) {
    files.sort((a, b) => b.at - a.at);
    const gallery = files.slice(0, 24).map((f) => {
      const file = `tests/${createHash("sha1").update(f.path).digest("hex").slice(0, 8)}-${basename(f.path).replace(/[^\w.-]/g, "_")}`;
      copyFileSync(f.path, join(repo, SHOTS_DIR, file));
      return { image: file, name: basename(f.path), at: new Date(f.at).toISOString() };
    });
    const prev = existing.find((e) => e.app === s.app && e.label === s.label && e.path === s.path);
    out.push(
      prev && prev.source !== "tests"
        ? { ...prev, gallery } // a browser capture stays the main picture; the test screenshots join it
        : { app: s.app, label: s.label, path: s.path, kind: "screen", url: relative(repo, resolve(folders[0])) || folders[0], at: gallery[0].at, ok: true, status: null, ms: null, image: gallery[0].image, source: "tests", gallery },
    );
    attached.push({ screen: s.label, path: s.path, files: gallery.map((g) => g.name) });
  }
  if (out.length) saveShots(repo, out);
  const unmatched = [...miss].map(([pattern, g]) => ({ pattern, ...g })).sort((a, b) => b.count - a.count);
  return { files: newest.size, attached: attached.sort((a, b) => a.screen.localeCompare(b.screen)), unmatched, ambiguous };
}

/** A file name as a glob for its group: android-tv-3-results → android-tv-*; bomb_Lobby → *_Lobby. */
function patternOf(name: string): string {
  const parts = name.split(/([-_~.])/);
  if (parts.length < 3) return name.replace(/\d+/g, "*");
  // keep the shared prefix words (a platform, a suite) and star the rest: groups files the same way a person would
  const words = parts.filter((_, i) => i % 2 === 0);
  const sep = parts[1];
  if (/^\d/.test(words[1] ?? "") || /^(android|ios|iphone|ipad|tv|phone|e2e|web)$/i.test(words[0])) return `${words[0]}${sep}${/^(tv|board)$/i.test(words[1] ?? "") ? words[1] + sep : ""}*`;
  return `*${sep}${words.at(-1)}`;
}

export function renderImport(r: ImportResult): string {
  const out: string[] = [];
  const n = r.attached.reduce((a, s) => a + s.files.length, 0);
  out.push(`${r.files} screenshots: ${n} attached to ${r.attached.length} screen${r.attached.length === 1 ? "" : "s"}, ${r.files - n} unmatched.`);
  for (const a of r.attached) out.push(`  ✓ ${a.screen.replace(/^screen /, "").padEnd(24)} ${a.files.length} · ${a.files.slice(0, 3).join(", ")}${a.files.length > 3 ? ", …" : ""}`);
  if (r.unmatched.length) {
    out.push("", "Unmatched (their names don't say which screen):");
    for (const u of r.unmatched.slice(0, 12)) out.push(`  · ${u.pattern.padEnd(24)} ${String(u.count).padStart(4)}  ${u.examples.join(", ")}  (${u.why})`);
    if (r.unmatched.length > 12) out.push(`  … ${r.unmatched.length - 12} more groups (--json for all)`);
    out.push("", "Map a group to its screen in codeistory.shots.json, then run this again:", `  "map": { "${r.unmatched[0].pattern}": "<screen>" }`);
  }
  return out.join("\n");
}
