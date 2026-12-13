/**
 * Launch readiness at the end of the build track (#75), for someone with no ops team. Ready to ship when:
 *   proved    every requirement is proved by checks codeistory ran
 *   reported  every unexpected failure on their flows is logged or reported somewhere (not silent)
 *   watched   an alarm watches each of them, so a failure in production reaches a person
 * Each check says what's missing, in the same words as cis readiness and cis alerts.
 */

import { flowsOfRepo } from "./reqs.ts";
import { globalHandlers, readinessOf } from "./readiness.ts";
import type { DB } from "./store.ts";

export interface ReadyCheck {
  key: "proved" | "reported" | "watched";
  ok: boolean;
  label: string;
  detail: string;
}
export interface LaunchReady {
  share: number; // criteria proved, 0..1
  checks: ReadyCheck[];
  ready: boolean;
}

interface ReqLike {
  id: string;
  state: string;
  proved: number;
  of: number;
  flows: { name: string; path: string; line: number }[];
  alarms: { state: string | null }[];
}

export function launchReady(repo: string, db: DB, reqs: ReqLike[]): LaunchReady {
  const proved = reqs.reduce((n, r) => n + r.proved, 0);
  const of = reqs.reduce((n, r) => n + r.of, 0);
  const notDone = reqs.filter((r) => r.state !== "done");
  const checks: ReadyCheck[] = [
    {
      key: "proved",
      ok: !notDone.length && reqs.length > 0,
      label: "Every requirement proved",
      detail: notDone.length ? `${reqs.length - notDone.length} of ${reqs.length}; not yet: ${notDone.slice(0, 4).map((r) => r.id).join(", ")}${notDone.length > 4 ? "…" : ""}` : `${reqs.length} of ${reqs.length}, ${of} criteria`,
    },
  ];
  // failures nobody would hear about, on the flows these requirements run through
  const silent: string[] = [];
  let traced = 0;
  try {
    const handlers = globalHandlers(repo, db);
    const wanted = new Set(reqs.flatMap((r) => r.flows.map((f) => `${f.path}:${f.line}`)));
    for (const f of flowsOfRepo(db).filter((x) => wanted.has(`${x.path}:${x.line}`))) {
      const rd = readinessOf(repo, db, f.entry as never, handlers);
      if (!rd) continue;
      traced++;
      for (const x of rd.failures) if (!x.expected && !x.handledLocally && !x.observed) silent.push(`${x.at} ${x.what}`);
    }
  } catch {}
  checks.push({
    key: "reported",
    ok: traced > 0 && !silent.length,
    label: "Every failure reported",
    detail: !traced ? "nothing built to trace yet" : silent.length ? `${silent.length} fail silently: ${silent.slice(0, 2).join("; ")}${silent.length > 2 ? "…" : ""} (cis readiness)` : `${traced} flow${traced === 1 ? "" : "s"} traced; each failure is logged or reported`,
  });
  const unwatched = reqs.filter((r) => !r.alarms.length);
  const firing = reqs.filter((r) => r.alarms.some((a) => a.state === "firing"));
  checks.push({
    key: "watched",
    ok: reqs.length > 0 && !unwatched.length && !firing.length,
    label: "Alarms watching",
    detail: firing.length ? `firing on ${firing.map((r) => r.id).join(", ")}` : unwatched.length ? `${unwatched.length === reqs.length ? `none of the ${reqs.length} has` : `${unwatched.length} of ${reqs.length} have`} an alarm watching what ${unwatched.length === 1 ? "it emits" : "they emit"} (cis alerts)` : `an alarm watches each of the ${reqs.length}`,
  });
  return { share: of ? proved / of : 0, checks, ready: checks.every((c) => c.ok) };
}
