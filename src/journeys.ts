/**
 * Journeys: what people do in the app from start to finish, clicked through in a browser with a picture after each step.
 * They're in codeistory.shots.json, a sentence for each step and what to do for it:
 *
 *   "journeys": {
 *     "Order a plant": { "size": "phone", "signedIn": true, "steps": [
 *       { "say": "Open the shop", "open": "/" },
 *       { "say": "Fill in where it goes", "fill": { "Name": "Sam", "Password": "$DEMO_PASSWORD" }, "choose": { "Country": "Norway" } },
 *       { "say": "Place the order", "click": "Order", "see": "Thank you" } ] },
 *     "Play a round": { "steps": [{ "say": "Pick a game", "picture": "2-pick-a-game" }] }
 *   }
 *
 * "click" is what the button, link or tab says, or a CSS selector. "see" is text that has to be there for the step to be
 * done. "picture" takes one the project's own UI tests saved, for an app no browser can open. Each journey starts in a
 * new browser, in the order they're written, on one start of the app. A box the browser itself puts up ("Leave this
 * page?") gets OK for an answer, and the step says so.
 *
 * "for" names the requirement a step shows ("R-004"). In a project started with `cis new` that's how codeistory knows
 * which of what was built nobody has a picture of yet.
 *
 * Nothing the page sends to another host gets there: it's stopped and said, so a demo can't reach somebody.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DB } from "./store.ts";
import { UserError } from "./store.ts";
import { CONFIG_FILE, envValue, fillField, isLocal, signIn, sizeOf, loadConfig, clockOf, wholePage, type Shot, type ShotsConfig } from "./shots.ts";

export interface Step {
  say: string;
  open?: string;
  fill?: Record<string, string>;
  choose?: Record<string, string>;
  check?: string | string[];
  click?: string | string[];
  press?: string;
  see?: string | string[];
  picture?: string;
  for?: string | string[]; // the requirements it shows
}
export interface Journey {
  size?: string;
  signedIn?: boolean;
  steps: Step[];
}
export interface StepAt {
  journey: string;
  n: number; // from 1
  say: string;
  route: string | null; // the screen it's on: "/orders/[id]"
  stopped?: string; // why it couldn't be done
  offers?: string[]; // what could be pressed there instead
  asked?: string[]; // what the browser's own box asked ("Leave?"), and got OK for an answer
  missed?: true; // an earlier step stopped, so it wasn't reached
}
export interface StepTaken extends StepAt {
  file: string | null;
  words: string[];
}

export const stepName = (journey: string, say: string) => `${journey} › ${say}`;
const DOES = ["open", "fill", "choose", "check", "click", "press", "see", "picture"] as const;

/** The journeys in the config, or what's wrong with them. */
export function journeysOf(cfg: ShotsConfig | null): [string, Journey][] {
  const all = Object.entries(cfg?.journeys ?? {});
  for (const [name, j] of all) {
    const bad = (why: string): never => {
      throw new UserError(`${CONFIG_FILE}, journey “${name}”: ${why}`);
    };
    if (!Array.isArray(j?.steps) || !j.steps.length) bad('it needs "steps"');
    const said = new Set<string>();
    j.steps.forEach((s, i) => {
      if (!s.say?.trim()) bad(`step ${i + 1} needs "say": what a person does there, in a sentence`);
      if (said.has(s.say)) bad(`two steps say “${s.say}”: each needs its own words`);
      said.add(s.say);
      const odd = Object.keys(s).filter((k) => k !== "say" && k !== "for" && !(DOES as readonly string[]).includes(k));
      if (odd.length) bad(`“${s.say}” has ${odd.map((o) => `"${o}"`).join(", ")}. A step can have ${DOES.map((d) => `"${d}"`).join(", ")}, and "for"`);
      for (const id of list(s.for)) if (!/^R-\d+$/.test(id)) bad(`“${s.say}” is "for" ${JSON.stringify(id)}: it takes a requirement's id, like "R-004"`);
      if (!DOES.some((d) => s[d] !== undefined)) bad(`“${s.say}” does nothing: add one of ${DOES.map((d) => `"${d}"`).join(", ")}`);
    });
    if (j.steps.some((s) => s.picture) && !j.steps.every((s) => s.picture)) bad("either every step has a picture from the UI tests, or none does");
    if (!j.steps[0].picture && !j.steps[0].open) bad(`the first step has to "open" a page`);
  }
  return all;
}
/** Which steps show each requirement. */
export function shownBy(all: [string, Journey][]): Map<string, { journey: string; n: number; say: string }[]> {
  const out = new Map<string, { journey: string; n: number; say: string }[]>();
  for (const [journey, j] of all) j.steps.forEach((s, i) => list(s.for).forEach((id) => out.set(id, [...(out.get(id) ?? []), { journey, n: i + 1, say: s.say }])));
  return out;
}
/** The pictures `cis journeys` took of the steps that show a requirement, as captures to judge it by. Of steps as they are now, that could be done. */
export function stepShots(repo: string): Map<string, Shot[]> {
  const out = new Map<string, Shot[]>();
  try {
    const by = shownBy(journeysOf(loadConfig(repo)));
    if (!by.size) return out;
    const dir = join(repo, ".codeistory", "journeys");
    const run = JSON.parse(readFileSync(join(dir, "result.json"), "utf8")) as { at: string; steps: (StepAt & { image: string | null })[] };
    for (const [id, steps] of by) for (const s of steps) {
      const t = run.steps.find((x) => x.journey === s.journey && x.n === s.n && x.say === s.say);
      if (!t?.image || t.stopped || !existsSync(join(dir, t.image))) continue;
      out.set(id, [...(out.get(id) ?? []), { app: "", label: "", path: "", kind: "screen", url: t.route ?? "", at: run.at, ok: true, status: 200, ms: null, image: `../journeys/${t.image}`, title: stepName(s.journey, s.say) }]);
    }
  } catch {} // none taken, or a config that can't be read: the Journeys page says so
  return out;
}
export const inBrowser = (all: [string, Journey][]) => all.filter(([, j]) => !j.steps[0].picture);

const list = <T>(x: T | T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
const SELECTOR = /^(css=|\[|#[\w-]+$|\.[\w-]+$|[a-z]+[[.#])/;
const WAIT = 6_000;

/** What says these words and can be pressed; the plainest reading first. */
async function pressable(page: any, words: string): Promise<any> {
  const until = Date.now() + WAIT;
  const ways = SELECTOR.test(words)
    ? [() => page.locator(words)]
    : [true, false].flatMap((exact) => [
        ...["button", "link", "tab", "menuitem", "option", "checkbox", "radio", "switch"].map((r) => () => page.getByRole(r, { name: words, exact })),
        () => page.getByText(words, { exact }),
        () => page.getByLabel(words, { exact }),
      ]);
  for (;;) {
    for (const way of ways) {
      const found: any[] = [];
      for (const l of await way().all().catch(() => [])) if (await l.isVisible().catch(() => false)) found.push(l);
      if (found.length === 1) return found[0];
      if (found.length > 1) throw new Error(`${found.length} things here say “${words}”: name the one to click with a CSS selector`);
    }
    if (Date.now() > until) throw new Error(`nothing here to click says “${words}”`);
    await page.waitForTimeout(200);
  }
}

async function act(page: any, base: string, s: Step, e: Record<string, string | undefined>) {
  if (s.open !== undefined) {
    const res = await page.goto(new URL(s.open, `${base}/`).href, { waitUntil: "domcontentloaded", timeout: 30_000 });
    if (res && res.status() >= 400) throw new Error(`${s.open} answered ${res.status()}`);
  }
  for (const [field, v] of Object.entries(s.fill ?? {})) {
    await fillField(page, field, envValue(v, e), WAIT).catch(() => {
      throw new Error(`no field here is called “${field}”`);
    });
  }
  for (const [field, v] of Object.entries(s.choose ?? {})) {
    const box = page.getByLabel(field, { exact: false }).first();
    await box.selectOption({ label: v }, { timeout: WAIT }).catch(() => {
      throw new Error(`“${v}” can't be chosen under “${field}” here`);
    });
  }
  for (const c of list(s.check)) await page.getByLabel(c).first().check({ timeout: WAIT }).catch(() => { throw new Error(`nothing here to tick is called “${c}”`); });
  for (const c of list(s.click)) {
    await (await pressable(page, c)).click({ timeout: WAIT }).catch((err: Error) => {
      throw new Error(/things here say|nothing here/.test(err.message) ? err.message : `“${c}” is there, and can't be clicked: something covers it, or it's switched off`);
    });
  }
  if (s.press) await page.keyboard.press(s.press);
  for (const t of list(s.see)) {
    await page.getByText(t, { exact: false }).filter({ visible: true }).first().waitFor({ timeout: WAIT }).catch(() => {
      throw new Error(`it doesn't say “${t}”`);
    });
  }
}

/** What can be pressed or filled in here, as a screen reader says it. */
async function offered(page: any): Promise<string[]> {
  const got = await page
    .evaluate(`[...document.querySelectorAll('button,a[href],input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch]')]
      .filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden")
      .map((e) => (e.getAttribute("aria-label") || e.labels?.[0]?.innerText || e.placeholder || e.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 60)).filter(Boolean)`)
    .catch(() => []);
  return [...new Set(got as string[])].slice(0, 30);
}

/** Chance, the same each time: a shuffled quiz asks in one order. */
const SAME_CHANCE = "(() => { let a = 1831565813; Math.random = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })()";

/** A picture once the page has stopped moving, or after a few tries. */
async function settled(page: any, path: string) {
  await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});
  await page.evaluate("document.fonts?.ready").catch(() => {});
  const take = () => wholePage(page, path);
  let last = await take();
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(200);
    const now = await take();
    if (now.equals(last)) return;
    last = now;
  }
}

/** Click through each journey once. `stopped`: what a page tried to send elsewhere. */
export async function walk(browser: any, base: string, cfg: ShotsConfig, all: [string, Journey][], out: string, e: Record<string, string | undefined>, routeOf: (path: string) => string | null, say: (s: string) => void = () => {}): Promise<{ steps: StepTaken[]; stopped: string[] }> {
  const steps: StepTaken[] = [];
  const stopped = new Set<string>();
  const allowed = new Set(cfg.compare?.allowed ?? []);
  for (const [k, [name, j]] of all.entries()) {
    const size = sizeOf(j.size, name);
    const ctx = await browser.newContext({ viewport: size, serviceWorkers: "block", ...(size.width < 600 ? { isMobile: true, hasTouch: true } : {}), reducedMotion: "reduce", locale: "en-US", timezoneId: "UTC" });
    try {
      await ctx.clock?.setFixedTime(clockOf(cfg).browser);
      await ctx.addInitScript(SAME_CHANCE);
      const elsewhere = (u: string) => !isLocal(u.replace(/^ws/, "http")) && !allowed.has(new URL(u).hostname);
      await ctx.route((u: URL) => /^https?:$/.test(u.protocol) && elsewhere(u.href), (r: any) => {
        const q = r.request();
        if (/^(GET|HEAD|OPTIONS)$/.test(q.method())) return r.continue();
        stopped.add(`${q.method()} to ${new URL(q.url()).hostname}`);
        return r.abort();
      });
      await ctx.routeWebSocket?.((u: URL) => elsewhere(u.href), (ws: any) => {
        stopped.add(`a live connection to ${new URL(ws.url()).hostname}`);
        ws.close();
      });
      const page = await ctx.newPage();
      let asked: string[] = [];
      page.on("dialog", (d: any) => {
        asked.push(String(d.message()).replace(/\s+/g, " ").trim().slice(0, 120));
        return d.accept().catch(() => {});
      });
      const taken = (s: Step, n: number, x: Partial<StepTaken>): StepTaken => ({ journey: name, n, say: s.say, route: null, file: null, words: [], ...x });
      let ended = false;
      if (j.signedIn) await signIn(page, cfg, base, e);
      for (const [i, s] of j.steps.entries()) {
        if (ended) {
          steps.push(taken(s, i + 1, { missed: true }));
          continue;
        }
        let why: string | undefined;
        asked = [];
        try {
          await act(page, base, s, e);
        } catch (err) {
          why = (err as Error).message.split("\n")[0];
          ended = true;
        }
        const file = join(out, `${k + 1}-${i + 1}.png`);
        const pictured = await settled(page, file).then(() => true, () => false);
        const words = String((await page.evaluate("document.body.innerText").catch(() => "")) ?? "").split(/[\n\t]+/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
        const at = page.url();
        steps.push(taken(s, i + 1, { file: pictured ? file : null, words, route: /^https?:/.test(at) ? routeOf(new URL(at).pathname) : null, ...(why ? { stopped: why, offers: await offered(page) } : {}), ...(asked.length ? { asked } : {}) }));
      }
      say(`  ${ended ? "✗" : "✓"} ${name}`);
    } finally {
      await ctx.close();
    }
  }
  return { steps, stopped: [...stopped] };
}

/** Which screen an address is, by the app's routes: the one with the fewest parts left open. */
export function routesOf(db: DB, app: string): (path: string) => string | null {
  const all = (db.prepare("SELECT label, url FROM entries WHERE kind = 'screen' AND app = ?").all(app) as { label: string; url: string | null }[])
    .map((r) => (r.url ?? r.label).split(" ").slice(1).join(" "))
    .filter((r) => r.startsWith("/"))
    .map((route) => ({ route, open: (route.match(/\{|:\w|\[|\*/g) ?? []).length, is: new RegExp(`^${route.replace(/\/$/, "").split("/").map((p) => (/^\[\.\.\.|\*/.test(p) ? ".+" : /[{[]|^:/.test(p) ? "[^/]+" : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/")}/?$`) }))
    .sort((a, b) => a.open - b.open);
  return (path) => all.find((r) => r.is.test(path))?.route ?? null;
}
