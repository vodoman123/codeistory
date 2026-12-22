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
  "how does do did is are was were the a an to of in on for with and or what when where which who why can could should would will i my me we our you your it its this that these those there their they them be been being work works working happen happens happening get gets got app code function screen page flow part bit way thing things please show tell explain about from into by at as some any while during whilst".split(" "),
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

/** Analytics or telemetry event definitions, and fakes/mocks outside the test folders. */
export function isRecordOrFake(path: string, name: string): boolean {
  const file = path.split("/").pop() ?? "";
  if (/^(analytics|telemetry|tracking|tracker|events?|metrics)\b/i.test(file.replace(/\.[^.]+$/, "").replace(/[A-Z]/g, (c, i) => (i ? " " + c : c)).toLowerCase())) return true;
  if (/(^|\.)(\w*Analytics\w*|\w*Telemetry\w*|\w*AnalyticsEvent\w*|Tracking\w*)\./.test(name)) return true;
  if (/(^|\/)(debug|fixtures?|mocks?|fakes?|stubs?|__mocks__)\//.test(path)) return true;
  // end-to-end and test scripts drive the app from outside, like UI tests: they show how to use it, not how it works
  if (/(^|[-_./])(e2e|test|tests|uitest|smoke|regression|selenium|appium)([-_.]|$)/i.test(file.replace(/\.[^.]+$/, "")) && /(^|\/)(scripts?|tools|bin)\//.test(path)) return true;
  return /(^|\.)(Fake|Mock|Stub|Pretend|Dummy)[A-Z]\w*/.test(name);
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
// where a doc turns from what the code does to what follows or what it depends on: "…goes back to joining",
// "so that…", and conditions ("…and, if they joined by phone, disconnects that phone")
const CONSEQUENCE = /\b(?:goes|go|went|comes|come|falls?|sends?|returns?|gets?) back to\b|\b(?:returns? to|so that|until|then|after which|which then|if|when|whenever|whether|after|once|unless|in case)\b/i;

/** The words of a doc that tell what follows from it: after "goes back to", "so that"…, or past its first sentence. */
function consequenceOf(doc: string | null | undefined): Set<string> {
  const d = String(doc ?? "").trim();
  const [first, ...rest] = d.split(/(?<=[.!?])\s+|\n\s*\n/);
  const parts = (first ?? "").split(CONSEQUENCE);
  const text = [...parts.slice(1), ...rest].join(" ");
  return new Set(words(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem));
}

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
  // whole words: iPhone, iPad, macOS, eBay are one word each ("phone" isn't in "iPhone"), not split at the capital
  const whole = (t: string) => t.replace(/\b([a-z])([A-Z][a-zA-Z]+)\b/g, (_, a: string, b: string) => a + b.toLowerCase());
  const stems = (t: string | null | undefined) => new Set(words(whole(String(t ?? ""))).split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stem));
  const fieldsOf = (r: Record<string, string>) => ({ name: stems(r.kind === "entry" ? r.name.replace(/^(screen|app|activity|application|api|cli|command|tool|job|cron|procedure|query|mutation) /, "") : r.name), meaning: stems(r.meaning), docs: stems(r.docs), strings: stems(r.strings), place: stems(r.place), code: stems(r.code) });
  // what a doc is about: the words of its first sentence, minus those used as the first half of a compound
  // ("guest Wi-Fi", "the join screen"): those name something else
  const subjectOf = (doc: string | null | undefined) => {
    // …and only up to where it turns to what follows ("everyone's phone goes back to joining", "so that…")
    const first = (String(doc ?? "").trim().split(/(?<=[.!?])\s+|\n\s*\n/)[0] ?? "").split(CONSEQUENCE)[0];
    const toks = first.match(/[\p{L}\p{N}][\p{L}\p{N}'-]*/gu) ?? [];
    const out = new Set<string>();
    toks.forEach((t, i) => {
      const next = toks[i + 1] ?? "";
      const compound = /^[A-Z]/.test(next) && /^[a-z]/.test(t) || /-/.test(next) || /^(screen|page|card|button|link|code|flow|sheet|view|form|dialog|banner|step)s?$/i.test(next);
      if (!compound) for (const w of words(t.replace(/^([a-z])([A-Z][a-zA-Z]+)$/, (_, a: string, b: string) => a + b.toLowerCase())).split(/\s+/)) out.add(stem(w));
    });
    return out;
  };
  // a word most places mention ("game" in a games app) says less than one few do ("buy"): weigh by rarity
  const parsed = rows.map((r) => ({ r, fields: fieldsOf(r) }));
  const df = new Map(terms.map((t) => [t, parsed.filter((x) => Object.values(x.fields).some((f) => f.has(t))).length]));
  const N = Math.max(parsed.length, 2);
  const weight = (t: string) => Math.max(0.25, Math.log(N / (1 + (df.get(t) ?? 0))) / Math.log(N));
  const total = terms.reduce((a, t) => a + weight(t), 0);
  const out: Place[] = [];
  for (const { r, fields } of parsed) {
    if ((r.kind === "fn" || r.kind === "branch") && isTestPath(r.path)) continue;
    const subject = subjectOf(r.docs);
    const after = consequenceOf(r.docs);
    let score = 0;
    let got = 0;
    let strong = 0;
    const matched: string[] = [];
    for (const t of terms) {
      let best = 0;
      let at: string | null = null;
      for (const [f, set] of Object.entries(fields) as [keyof typeof W, Set<string>][]) if (W[f] > best && set.has(t)) [best, at] = [W[f], f];
      // a doc word outside what the doc is about ("…its page goes back to the join screen") says less
      if (at === "docs" && !subject.has(t)) best = W.strings * 2;
      if (best) {
        score += best * weight(t);
        // a word only in its code or strings answers the question less than one in its name, doc or summary
        got += weight(t) * Math.min(1, best / W.docs);
        // sure needs every word in its name, its summary, or what its doc is about
        if (at === "name" || at === "meaning" || (at === "docs" && subject.has(t))) strong++;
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
    // (near the repo root: com/example/app is a Kotlin package, not an examples folder)
    if (/^(?:[^/]+\/)?(scripts?|tools|e2e|bin|fastlane|\.github|docs?|examples?)\//.test(r.path)) score *= 0.4;
    // an analytics event's definition (AnalyticsEvent.playerJoined) or a test helper outside the tests names an
    // action without doing it: below the code that does, and never sure on its own
    const record = isRecordOrFake(r.path, r.kind === "fn" || r.kind === "branch" ? String(r.ref).split("::").pop() ?? "" : "") || fields.place.has("drivesui");
    if (record) score *= 0.15;
    // a word of the question the doc names only as what follows ("their page goes back to the join screen"): the
    // place does something else, with that as a result
    if (matched.some((t) => after.has(t) && !fields.name.has(t) && !subject.has(t) && !fields.meaning.has(t))) score *= 0.15;
    out.push({ kind: r.kind as Place["kind"], ref: r.ref, path: r.path, line: Number(r.line), name: r.kind === "fn" ? r.name.split(" ")[0] : r.kind === "branch" ? r.meaning : r.name, score, matched, full: strong === terms.length && !record });
  }
  return out.sort((a, b) => b.score - a.score || a.name.length - b.name.length).slice(0, limit);
}
