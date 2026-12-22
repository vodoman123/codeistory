/**
 * "How does a guest join the room?" → the places in the code that answer it, ranked: entry points and screens
 * first, then chart steps, then functions. Plain code, no model: the question's words (question words dropped,
 * "joins/joining/joined" folded to "join") are matched against what each place is called and what is written
 * about it (doc comments, model summaries when there are any, its strings), weighted by where they match.
 *
 * It's an approximation, so it says how sure it is: when the best isn't clearly ahead, callers offer the top few
 * instead of presenting one as the answer.
 */

import { isTestPath } from "./parse.ts";
import { words } from "./search.ts";
import type { DB } from "./store.ts";

const STOP = new Set(
  "how does do did is are was were the a an to of in on for with and or what when where which who why can could should would will i my me we our you your it its this that these those there their they them be been being work works working happen happens happening get gets got app code function screen page flow part bit way thing things please show tell explain about from into by at as some any".split(" "),
);

/** A word's stem, enough to fold the forms people use: joins, joining, joined → join; buys → buy; notes → note. */
export function stem(w: string): string {
  let s = w.toLowerCase();
  if (s.length > 5 && s.endsWith("ing")) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith("ied")) s = s.slice(0, -3) + "y";
  else if (s.length > 4 && s.endsWith("ed")) s = s.slice(0, -2);
  else if (s.length > 4 && s.endsWith("ies")) s = s.slice(0, -3) + "y";
  else if (s.length > 3 && s.endsWith("es") && /(s|x|ch|sh)es$/.test(s)) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1);
  if (s.length > 3 && /([^aeiou])\1$/.test(s) && !/(ll|ss)$/.test(s)) s = s.slice(0, -1); // shopp(ing) → shop
  if (s.length > 4 && s.endsWith("e") && !s.endsWith("ee")) s = s.slice(0, -1); // remove, removing → remov
  return s;
}

export function questionTerms(q: string): string[] {
  return [...new Set((q.match(/[\p{L}\p{N}]+/gu) ?? []).flatMap((t) => words(t).split(/\s+/)).map((t) => t.toLowerCase()).filter((t) => t.length > 1 && !STOP.has(t)).map(stem))];
}

export interface Place {
  kind: "entry" | "box" | "fn" | "branch";
  ref: string; // entry chart key, box ref (key#path), function id, or a branch (function id@line)
  path: string;
  line: number;
  name: string;
  score: number;
  matched: string[]; // the question's terms it matched
  full: boolean; // every term matched where it says most: its name, doc or summary
}

// how much a match says, by where it is
// strings weigh little: a UI hint that mentions an action ("Remove them in Players") isn't the code that does it
const W = { name: 5, meaning: 3, docs: 3, strings: 0.8, place: 1, code: 0.4 } as const;

/** The places that answer a question, best first (scored; at most `limit`). */
export function rankPlaces(db: DB, question: string, limit = 10): Place[] {
  let terms = questionTerms(question);
  const rows = db.prepare("SELECT kind, ref, path, line, name, meaning, docs, strings, code, place FROM search").all() as Record<string, string>[];
  // two words the code writes as one: "logging in" → login, "sign up" → signup, "check out" → checkout
  const raw = (question.match(/[\p{L}\p{N}]+/gu) ?? []).map((t) => t.toLowerCase());
  const vocab = new Set(rows.flatMap((r) => words(String(r.name ?? "")).split(/\s+/)));
  for (let i = 0; i + 1 < raw.length; i++) {
    const joined = [raw[i] + raw[i + 1], stem(raw[i]) + raw[i + 1]].find((j) => vocab.has(j));
    if (!joined) continue;
    terms = [...terms.filter((t) => t !== stem(raw[i]) && t !== stem(raw[i + 1])), stem(joined)];
  }
  terms = [...new Set(terms)];
  if (!terms.length) return [];
  const stems = (t: string | null | undefined) => new Set(words(String(t ?? "")).split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem));
  const fieldsOf = (r: Record<string, string>) => ({ name: stems(r.kind === "entry" ? r.name.replace(/^(screen|app|activity|application|api|cli|command|tool|job|cron|procedure|query|mutation) /, "") : r.name), meaning: stems(r.meaning), docs: stems(r.docs), strings: stems(r.strings), place: stems(r.place), code: stems(r.code) });
  // a word most places mention ("game" in a games app) says less than one few do ("buy"): weigh by rarity
  const parsed = rows.map((r) => ({ r, fields: fieldsOf(r) }));
  const df = new Map(terms.map((t) => [t, parsed.filter((x) => Object.values(x.fields).some((f) => f.has(t))).length]));
  const N = Math.max(parsed.length, 2);
  const weight = (t: string) => Math.max(0.25, Math.log(N / (1 + (df.get(t) ?? 0))) / Math.log(N));
  const total = terms.reduce((a, t) => a + weight(t), 0);
  const out: Place[] = [];
  for (const { r, fields } of parsed) {
    if ((r.kind === "fn" || r.kind === "branch") && isTestPath(r.path)) continue;
    let score = 0;
    let got = 0;
    let strong = 0;
    const matched: string[] = [];
    for (const t of terms) {
      let best = 0;
      for (const [f, set] of Object.entries(fields) as [keyof typeof W, Set<string>][]) if (W[f] > best && set.has(t)) best = W[f];
      if (best) {
        score += best * weight(t);
        // a word only in its code or strings answers the question less than one in its name, doc or summary
        got += weight(t) * Math.min(1, best / W.docs);
        if (best >= W.docs) strong++;
        matched.push(t);
      }
    }
    if (!matched.length) continue;
    const coverage = got / total;
    score *= coverage * coverage; // a place that answers half the question is worth a quarter
    if (terms.every((t) => fields.name.has(t))) score *= 1.5; // named for exactly what was asked
    // an entry point or screen is where "how does X work" is answered; a step in its chart is next best
    // a branch ("kind is join" inside a render()) is a step, like a chart box
    score *= r.kind === "entry" ? 1.6 : r.kind === "box" || r.kind === "branch" ? 1.3 : 1;
    // build and test tooling answers "how does the build work", not "how does the app work"
    // (and docs and examples: a design mock-up's code isn't the app's)
    if (/(^|\/)(scripts?|tools|e2e|bin|fastlane|\.github|docs?|examples?)\//.test(r.path)) score *= 0.4;
    out.push({ kind: r.kind as Place["kind"], ref: r.ref, path: r.path, line: Number(r.line), name: r.kind === "fn" ? r.name.split(" ")[0] : r.kind === "branch" ? r.meaning : r.name, score, matched, full: strong === terms.length });
  }
  return out.sort((a, b) => b.score - a.score || a.name.length - b.name.length).slice(0, limit);
}
