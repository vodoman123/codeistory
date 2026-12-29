/**
 * The page for a change, by what was asked for rather than by requirement: a feature rewords several requirements, and
 * two features can reword the same one. Read from which branch or commit first had each rule, open question and named state of a screen.
 */

import { CONFIG_FILE } from "./shots.ts";
import type { ScreenItem } from "./screens.ts";
import { asksOf } from "./shared.ts";

export interface Ask {
  title: string;
  reqs: string[]; // the requirements shown under it: the ones it rewords more than the others do
  rules: string[]; // every criterion it rewords or adds: "R-001/A2"
  decided?: boolean; // made only of what a person decided since
  also: { req: string; criteria: string[] }[]; // what it rewords in one that's shown under another
}
export interface Grouped {
  asks: Ask[];
  /** Where a screen is shown: under which ask, and which of its requirements (null: under the ask itself). -1: named once they were put together. */
  screens: Record<string, { ask: number; req: string | null; too: number[] }>; // too: others whose words are on it as well
  /** Whose an open question is, by "R-001\tits text"; -1: it came up when they were put together. */
  open: Record<string, number>;
}

export function grouped(repo: string, base: string, reqs: { id: string; file: string; leftOpen: string[] }[], screens: ScreenItem[]): Grouped | null {
  const found = asksOf(repo, base);
  if (!found) return null;
  const shown = new Set(reqs.map((r) => r.id));
  const home = new Map<string, number>();
  for (const id of shown) {
    const n = found.asks.map((a) => a.reqs.find((r) => r.id === id)?.criteria.length ?? 0);
    if (Math.max(...n) > 0) home.set(id, n.indexOf(Math.max(...n)));
  }
  const asks = found.asks.map((a, i) => ({
    title: a.title,
    rules: a.reqs.flatMap((r) => r.criteria.map((c) => `${r.id}/${c}`)),
    reqs: a.reqs.filter((r) => home.get(r.id) === i).sort((x, y) => y.criteria.length - x.criteria.length).map((r) => r.id),
    also: a.reqs.filter((r) => home.has(r.id) && home.get(r.id) !== i).map((r) => ({ req: r.id, criteria: r.criteria })),
  }));
  const places: Grouped["screens"] = {};
  for (const s of screens) {
    if (!s.asked.length) continue;
    // a state that was named for this change says who wanted it seen
    const [page, state] = s.screen.split(" · ");
    const named = state && s.verdict === "new" ? found.whose(CONFIG_FILE, (text) => hasState(text, page, state)) : null;
    const said = s.verdict === "changed" ? found.says(s.came) : []; // whose words are on it now
    const first = home.get(s.asked.find((id) => home.has(id)) ?? "");
    const ask = named === "joined" ? -1 : (named ?? (first !== undefined && said.includes(first) ? first : (said[0] ?? first)));
    if (ask !== undefined) places[s.subject] = { ask, req: s.asked.find((id) => home.get(id) === ask) ?? null, too: said.filter((i) => i !== ask) };
  }
  const open: Grouped["open"] = {};
  for (const r of reqs) for (const text of r.leftOpen) {
    const by = found.whose(r.file, (file) => file.replace(/\s+/g, " ").includes(text));
    const ask = by === "joined" ? -1 : (by ?? home.get(r.id));
    if (ask !== undefined) open[`${r.id}\t${text}`] = ask;
  }
  return { asks, screens: places, open };
}

/** Whether the file that names a screen's states has this one; an app's own screens can be kept under it. */
function hasState(text: string, page: string, state: string): boolean {
  try {
    const j = JSON.parse(text);
    return [j, ...Object.values(j.apps ?? {})].some((a: any) => a?.screens?.[page]?.states && state in a.screens[page].states);
  } catch {
    return false;
  }
}
