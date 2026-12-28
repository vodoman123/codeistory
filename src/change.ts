/**
 * What a branch changes that a person would care about, on one page: the words of its requirements and the screens it
 * alters, each with who asked for it, to agree to or send back. What nobody asked for comes first.
 */

import { acceptView, baseOf, type AcceptView } from "./accept.ts";
import { agreedNow, appData, inChange, type AppData } from "./app.ts";
import { beforeAfter } from "./beforeafter.ts";
import { resolveRange } from "./card.ts";
import { coversOf, screensOf, type ScreenItem, type Screens } from "./screens.ts";
import type { DB } from "./store.ts";

export interface ChangeView {
  base: { ref: string; branch: string | null };
  open: number; // what still needs an answer
  words: (AcceptView & { agreed: boolean })[];
  broken: { req: string; title: string; why: string }[]; // what was agreed and doesn't hold now
  screens: Screens;
}

export async function changeView(repo: string, db: DB, data?: AppData): Promise<ChangeView> {
  const d = data ?? (await appData(repo, db));
  const { ref, branch } = baseOf(repo);
  const words: ChangeView["words"] = [];
  for (const r of d.reqs.filter(inChange)) words.push({ ...(await acceptView(repo, db, r.id, d)), agreed: agreedNow(r) });
  return {
    base: { ref, branch },
    open: d.change?.open ?? 0,
    words,
    broken: d.reqs.filter((r) => r.state === "broken").map((r) => ({ req: r.id, title: r.title, why: [...r.criteria.filter((c) => c.state === "broken").map((c) => `${c.id} ${c.text}`), ...r.gone.map((g) => `${g} is gone`)].join(" ") || r.why })),
    screens: screensOf(repo, coversOf(repo, d.reqs).covers),
  };
}

// ---------------------------------------------------------------- taking the pictures from the page

export interface Shooting {
  running: boolean;
  say: string;
  error: string | null;
}
const now = new Map<string, Shooting>();
export const shooting = (repo: string): Shooting => now.get(repo) ?? { running: false, say: "", error: null };
/** Run both versions and photograph them, telling `push` how it's going. One at a time. */
export function shoot(repo: string, push: (s: Shooting) => void): Shooting {
  if (shooting(repo).running) return shooting(repo);
  const set = (s: Shooting) => (now.set(repo, s), push(s));
  set({ running: true, say: "Starting…", error: null });
  void (async () => {
    try {
      await beforeAfter(repo, resolveRange(repo), { say: (t) => set({ running: true, say: t.trim(), error: null }) });
      set({ running: false, say: "", error: null });
    } catch (e) {
      set({ running: false, say: "", error: (e as Error).message });
    }
  })();
  return shooting(repo);
}

// ---------------------------------------------------------------- in the terminal, and for an agent

/** Where the screens stand, in a line. */
export function screensLine(s: Screens): string {
  const n = s.same.length;
  const opened = s.opened ? " when opened" : "";
  if (s.state === "none" || s.state === "unset") return s.touched ? `Screens weren't looked at. ${s.why} ${s.state === "unset" ? "Say how to run the app, then run cis before-after." : "Run cis before-after."}` : "No app code changed.";
  const parts = [
    ...(s.state === "stale" ? [`The pictures are old. ${s.why} Run cis before-after again.`] : []),
    n && !s.items.length && !s.unread.length ? `All ${n} screens look the same${opened}.` : n ? `${n} other screen${n === 1 ? " looks" : "s look"} the same${opened}.` : "",
    ...(n && s.opened ? ["Anything that only shows after a click or a tap wasn't looked at."] : []),
    ...(s.only ? [`Only ${s.only.join(", ")} was looked at.`] : []),
  ];
  return parts.filter(Boolean).join(" ");
}

export function renderChange(v: ChangeView): string {
  const out = [`What this branch changes, compared with ${v.base.ref}: ${v.open ? `${v.open} to answer` : "nothing waiting for an answer"}`];
  const screen = (i: ScreenItem) => {
    const said = i.state === "agreed" ? `agreed by ${i.by}` : i.state === "sent back" ? `sent back by ${i.by}: ${i.note}` : `waiting for an answer${i.note ? ` (sent back before: ${i.note})` : ""}`;
    return `  ${i.state === "agreed" ? "✓" : i.state === "sent back" ? "✗" : "·"} ${i.screen}  ${i.what}; ${said}`;
  };
  if (v.broken.length) out.push("", "Agreed, and doesn't hold now", ...v.broken.map((b) => `  ✗ ${b.req} ${b.why}`));
  const loose = v.screens.items.filter((i) => !i.asked.length);
  if (loose.length) out.push("", "Nobody asked for this", ...loose.flatMap((i) => [screen(i), `      ${i.why}`]));
  for (const w of v.words) {
    out.push("", `${w.req.id} ${w.req.title}  (${w.agreed ? `words agreed` : w.sentBack ? `sent back: ${w.sentBack.note}` : "words waiting for an answer"}; ${w.req.proved} of ${w.req.of} proved)`);
    for (const c of [...w.about.map((a) => ({ ...a, kind: "changed" })), ...w.changed]) out.push(`  ${c.id}${c.kind === "added" ? " (new)" : ""}: ${c.words.map((x) => (x.op === "=" ? x.t : x.op === "+" ? `{+${x.t}+}` : `[-${x.t}-]`)).join("")}`);
    for (const c of w.removed) out.push(`  ${c.id} (removed): [-${c.text}-]`);
    out.push(...v.screens.items.filter((i) => i.asked[0] === w.req.id).map(screen));
  }
  if (v.screens.unread.length) out.push("", "Couldn't be compared", ...v.screens.unread.map((u) => `  ${u.screen}  ${u.what}`));
  const line = screensLine(v.screens);
  if (line) out.push("", line);
  if (v.open) out.push("", "A person answers on the page: cis serve, then This change.");
  return out.join("\n");
}
