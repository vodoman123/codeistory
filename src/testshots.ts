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

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, join, relative, resolve } from "node:path";
import { loadConfig, loadShots, saveShots, SHOTS_DIR, type Shot } from "./shots.ts";
import { bundleShots } from "./xcresult.ts";
import { UserError, type DB } from "./store.ts";

const IMAGE = /\.(png|jpe?g|heic)$/i;
const MAX_FILES = 20_000;

export interface ImportResult {
  files: number; // images found (newest copy of each name)
  attached: { screen: string; path: string; files: string[] }[];
  unmatched: { pattern: string; count: number; examples: string[]; why: string }[];
  ambiguous: number;
  warnings: string[]; // map lines that name no screen, with the closest names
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
// Only clear platform words: "phone", "web" or "tv" could be another surface (a guest's browser page, a TV app)
const LEAD = /^(\d+|android|androidtv|ios|iphone|ipad|tvos|appletv|macos|chromium|webkit|firefox|e2e|ui|test|tests|screen|screenshot|shot|snapshot|light|dark)$/;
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

  // the newest copy of each file name; an Xcode result bundle is exported first (its screenshots, each with its test)
  const found: { path: string; at: number; rel: string; test?: string }[] = [];
  for (const f of folders) {
    const root = resolve(f);
    if (!existsSync(root)) throw new UserError(`no folder ${f}`);
    if (/\.xcresult\/?$/.test(root)) {
      const b = bundleShots(root);
      for (const x of b.shots) found.push({ path: x.path, at: x.at, rel: relative(b.dir, x.path), test: x.test });
      continue;
    }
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
  /** A map value as a person writes it: "Room (iOS)", "screen Room (iOS)", "Room", "Room @ android". */
  const mapTarget = (target: string): Screen[] => {
    const [label, where] = target.split(/\s*@\s*/);
    const want = label.trim().toLowerCase().replace(/^screen /, "");
    const printed = (sc: Screen) => sc.label.toLowerCase().replace(/^(screen|app|activity|application) /, "");
    return screens.filter((sc) => printed(sc) === want || sc.name.toLowerCase() === want || sc.label.toLowerCase() === label.trim().toLowerCase()).filter((sc) => !where || sc.path.includes(where));
  };
  const warnings: string[] = [];
  for (const { target } of maps) {
    if (mapTarget(target).length) continue;
    // the closest names: sharing a word, else starting alike
    const tw = wordsOf(target.split("@")[0].replace(/^screen /i, ""));
    const near = [...new Set(screens.filter((sc) => sc.words.some((w) => tw.includes(w)) || sc.name.toLowerCase().startsWith(target.slice(0, 3).toLowerCase())).map((sc) => sc.label.replace(/^screen /, "")))].slice(0, 3);
    warnings.push(`map: no screen named '${target}'${near.length ? ` (did you mean ${near.map((n) => `'${n}'`).join(", ")}?)` : " (cis entries lists the screens)"}`);
  }
  const byScreen = new Map<Screen, (typeof found)[number][]>();
  const missed: { name: string; ext: string; why: string }[] = [];
  let ambiguous = 0;
  const pick = (cands: Screen[], file: string) => {
    const plat = PLATFORM.find(([word]) => word.test(file));
    return plat ? cands.filter((s) => plat[1].test(s.path)) : cands;
  };
  /** One name against the screens: the screens it names, or why it names none. */
  const byName = (name: string, rel: string): { hits: Screen[]; why: string } => {
    const fw = wordsOf(name);
    let cands = screens.filter((s) => startsWith(fw, s.words));
    // the longest name wins when it contains the others: "players sheet" over "players"
    cands = cands.filter((c) => !cands.some((o) => o.words.length > c.words.length && contains(o.words, c.words)));
    const names = new Set(cands.map((c) => c.name.toLowerCase()));
    if (names.size > 1) return { hits: [], why: `names ${[...names].join(" and ")}` };
    const hits = pick(cands, rel);
    if (cands.length && !hits.length) return { hits, why: `"${cands[0].name}" is a screen, but not on the platform its path names` };
    if (cands.length && hits.length !== 1) return { hits, why: `"${cands[0].name}" is a screen in ${hits.length} places; say which with "${cands[0].name} @ <path part>"` };
    return { hits, why: cands.length ? "" : "names no screen" };
  };
  for (const x of newest.values()) {
    const name = basename(x.path).replace(IMAGE, "");
    let hits: Screen[] = [];
    let why = "";
    const m = maps.find((mp) => mp.re.test(basename(x.path)) || mp.re.test(x.rel));
    if (m) {
      hits = mapTarget(m.target);
      if (hits.length > 1) hits = pick(hits, x.rel);
      if (!hits.length) why = `the map names "${m.target}", which isn't a screen`;
      else if (hits.length > 1) why = `the map's "${m.target}" is a screen in ${hits.length} places; add "@ <path part>"`;
    } else {
      ({ hits, why } = byName(name, x.rel));
      // a name made of ~-separated parts ("M~Mobile~Room~Host picked a name"): a part that is exactly a screen's
      // name says which screen it is
      if (!hits.length && why === "names no screen" && name.includes("~")) {
        const parts = name.split("~").map(wordsOf);
        let cands = screens.filter((sc) => parts.some((p) => p.length === sc.words.length && p.every((w, i) => w === sc.words[i])));
        if (new Set(cands.map((c) => c.name.toLowerCase())).size === 1) {
          cands = pick(cands, x.rel);
          if (cands.length === 1) hits = cands;
          else if (cands.length > 1) why = `"${cands[0].name}" is a screen in ${cands.length} places; say which with "${cands[0].name} @ <path part>"`;
        }
      }
      // the name doesn't say: the folder it's in might (screens/Shop/1.png), or the test class that took it
      // (ShopTests/testAskToBuy → Shop). Only when the name named nothing: an ambiguous name stays ambiguous.
      if (!hits.length && why === "names no screen") {
        const dirs = x.rel.split("/").slice(0, -1).reverse().map((d) => d.replace(/\(\)$/, "").replace(/(UI)?Tests?$/, "")).filter((d) => d && !/^(ios|android|test\w*)$/i.test(d));
        for (const d of dirs) {
          const r = byName(d, x.rel);
          if (r.hits.length === 1 || r.why !== "names no screen") {
            if (r.hits.length === 1) ({ hits, why } = r);
            break;
          }
        }
      }
    }
    if (hits.length === 1) {
      const list = byScreen.get(hits[0]) ?? [];
      list.push(x);
      byScreen.set(hits[0], list);
    } else {
      if (why.startsWith("names ") || why.includes("places")) ambiguous++;
      missed.push({ name, ext: x.path.slice(x.path.lastIndexOf(".")), why });
    }
  }
  const miss = groupMissed(missed);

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
      return { image: file, name: basename(f.path), at: new Date(f.at).toISOString(), ...(f.test ? { test: f.test } : {}) };
    });
    const prev = existing.find((e) => e.app === s.app && e.label === s.label && e.path === s.path);
    out.push(
      prev && prev.source !== "tests"
        ? { ...prev, gallery } // a browser capture stays the main picture; the test screenshots join it
        : { app: s.app, label: s.label, path: s.path, kind: "screen", url: sourceOf(repo, folders), at: gallery[0].at, ok: true, status: null, ms: null, image: gallery[0].image, source: "tests", gallery },
    );
    attached.push({ screen: s.label, path: s.path, files: gallery.map((g) => g.name) });
  }
  if (out.length) saveShots(repo, out);
  // the ones a journey's steps name are kept whichever screen they show, or none
  const wanted = new Set(Object.values(cfg.journeys ?? {}).flatMap((j) => (j.steps ?? []).map((s) => s.picture)).filter(Boolean));
  const named: Record<string, string> = loadNamed(repo);
  for (const f of newest.values()) {
    const name = [basename(f.path), basename(f.path).replace(IMAGE, "")].find((n) => wanted.has(n));
    if (!name) continue;
    named[name] = `tests/${createHash("sha1").update(f.path).digest("hex").slice(0, 8)}-${basename(f.path).replace(/[^\w.-]/g, "_")}`;
    copyFileSync(f.path, join(repo, SHOTS_DIR, named[name]));
  }
  if (Object.keys(named).length) writeFileSync(join(dir, "named.json"), JSON.stringify(named, null, 1));
  const unmatched = [...miss].map(([pattern, g]) => ({ pattern, ...g })).sort((a, b) => b.count - a.count);
  return { files: newest.size, attached: attached.sort((a, b) => a.screen.localeCompare(b.screen)), unmatched, ambiguous, warnings };
}

/** Pictures a journey's steps name, by that name: a file in .codeistory/shots. */
export function loadNamed(repo: string): Record<string, string> {
  try {
    return JSON.parse(readFileSync(join(repo, SHOTS_DIR, "tests", "named.json"), "utf8"));
  } catch {
    return {};
  }
}

/** Where the screenshots came from, as a person would say it: a repo path, or ~/… outside the repo. */
function sourceOf(repo: string, folders: string[]): string {
  const f = resolve(folders[0]);
  const rel = relative(repo, f);
  const shown = !rel.startsWith("..") ? rel || "." : process.env.HOME && f.startsWith(process.env.HOME) ? "~" + f.slice(process.env.HOME.length) : f;
  return folders.length > 1 ? `${shown} and ${folders.length - 1} more` : shown;
}

/**
 * Unmatched names in groups a person would map with one line: the longest shared prefix of separator-split
 * parts ("M~Mobile~Room~*", "phone-board-*"), else a shared last part ("*_Lobby"), else the name itself.
 */
function groupMissed(missed: { name: string; ext: string; why: string }[]): Map<string, { count: number; examples: string[]; why: string }> {
  const split = (n: string) => n.split(/(?<=[-_~.])/); // keeps each separator on the part before it
  const prefixes = new Map<string, number>();
  const suffixes = new Map<string, number>();
  for (const m of missed) {
    const parts = split(m.name);
    for (let k = 1; k < parts.length; k++) prefixes.set(parts.slice(0, k).join("") + "*", (prefixes.get(parts.slice(0, k).join("") + "*") ?? 0) + 1);
    if (parts.length > 1) suffixes.set("*" + parts.at(-1)!.replace(/^/, parts.at(-2)!.slice(-1)), (suffixes.get("*" + parts.at(-2)!.slice(-1) + parts.at(-1)) ?? 0) + 1);
  }
  const out = new Map<string, { count: number; examples: string[]; why: string }>();
  for (const m of missed) {
    const parts = split(m.name);
    let pattern = m.name;
    for (let k = parts.length - 1; k >= 1; k--) {
      const p = parts.slice(0, k).join("") + "*";
      if ((prefixes.get(p) ?? 0) >= 2 && p.length > 3) {
        pattern = p;
        break;
      }
    }
    if (pattern === m.name && parts.length > 1) {
      const sfx = "*" + parts.at(-2)!.slice(-1) + parts.at(-1);
      if ((suffixes.get(sfx) ?? 0) >= 2) pattern = sfx;
    }
    pattern += m.ext;
    const g = out.get(pattern) ?? { count: 0, examples: [], why: m.why };
    g.count++;
    if (g.examples.length < 3) g.examples.push(m.name + m.ext);
    out.set(pattern, g);
  }
  return out;
}

export function renderImport(r: ImportResult): string {
  const out: string[] = [...r.warnings, ...(r.warnings.length ? [""] : [])];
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
