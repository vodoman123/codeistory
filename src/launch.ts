/**
 * A launch readiness review drafted from the code (#61). Launch reviews (operational readiness reviews, go-live
 * checklists) are written by hand and mostly guessed; most of their questions are about code, and the index
 * answers them with evidence.
 *
 * One review per app: a verdict with the rules that set it, the main journey with screenshots, every entry
 * point's tests, failures, success signal, alerts and guards, the top risks with evidence, how the app is run
 * (health checks, error tracking, tracing, flags, rate limits, migrations, timeouts, CI, deploy, runbooks,
 * default secrets), its external dependencies, and the questions only an owner can answer, pre-filled with what
 * the code hints. Every claim says where it came from; unknowns are listed, not guessed.
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { emittedNames, findRules, matchAlerts } from "./alerts.ts";
import { chartKey, parseChart } from "./chart.ts";
import { e2eFlowSync, type Expanded } from "./e2e.ts";
import { leaks, races } from "./edges.ts";
import type { Step } from "./flow.ts";
import { missingGuards } from "./guards.ts";
import { current } from "./infer.ts";
import { loadMonitors } from "./monitors.ts";
import { globalHandlers, readinessOfFlow } from "./readiness.ts";
import { loadShots, SHOTS_DIR, type Shot } from "./shots.ts";
import { getMeta, type DB } from "./store.ts";
import * as reqsMod from "./reqs.ts";
import * as views from "./views.ts";

export type Source = "code" | "monitoring" | "live" | "model" | "repo";
export type Severity = "high" | "medium" | "low";

export interface Risk {
  severity: Severity;
  title: string;
  detail: string;
  at: string[]; // path:line evidence
  source: Source;
}

export interface EntryReview {
  label: string;
  url: string | null;
  kind: string;
  at: string;
  says: string | null; // what it does, written by a model
  step: number | null; // its place on the main journey
  tests: { functions: number; withTests: number; e2e: number };
  failures: { total: number; unreported: number; expected: number; examples: { what: string; at: string }[] };
  success: "metric" | "event" | "log" | null;
  alerted: { errors: boolean; success: boolean };
  guards: string[]; // guards its siblings have and it doesn't
  live: { status: number | null; ok: boolean; image: string | null; note: string | null; console: number } | null;
  deps: string[];
}

export interface OpsFact {
  topic: string;
  status: "found" | "missing" | "partial";
  detail: string;
  at: string[];
}

export interface Question {
  topic: string;
  question: string;
  hint: string;
}

export interface LaunchReview {
  app: string;
  kind: string;
  says: string | null;
  head: string;
  date: string;
  verdict: "ready" | "ready with risks" | "not ready";
  why: string[];
  journey: { text: string; entry: string; review: EntryReview | null }[];
  entries: EntryReview[];
  risks: Risk[];
  ops: OpsFact[];
  deps: { name: string; entries: number }[];
  questions: Question[];
  /** Requirements (#62) for this app's flows: what people agreed it should do, and the evidence it does. */
  requirements: { reqs: { id: string; title: string; status: string; verified: number; criteria: number; failing: number; drift: boolean; path: string }[]; flows: number; covered: number; uncovered: string[] } | null;
  numbers: { entries: number; testedPct: number; unreportedFlows: number; measured: number; alertRules: number; live: number; liveFailed: number };
}

// ---------------------------------------------------------------- how the app is run, from the repo

function gitFiles(repo: string): string[] {
  try {
    return execFileSync("git", ["-C", repo, "ls-files"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

function opsOf(repo: string, db: DB, inApp: (p: string) => boolean, entries: EntryReview[], hasHandlers: { sentry: boolean; any: boolean }, alertRules: number, alertTools: string[], metrics: number): { ops: OpsFact[]; risks: Risk[]; hints: Record<string, string> } {
  const files = gitFiles(repo);
  const ui = entries.length > 0 && entries.every((e) => e.kind === "screen"); // pages only: its server is another app
  const read = (p: string) => {
    try {
      return readFileSync(join(repo, p), "utf8");
    } catch {
      return "";
    }
  };
  // the app's own manifests, and the repo root's (shared by every app)
  const manifests = files.filter((p) => /(^|\/)(package\.json|pyproject\.toml|requirements[\w.-]*\.txt|Pipfile|go\.mod|Gemfile)$/.test(p) && !p.includes("node_modules/") && (inApp(p) || !p.includes("/")));
  const deps = manifests.map(read).join("\n").toLowerCase();
  const has = (rx: RegExp) => rx.test(deps);
  const ops: OpsFact[] = [];
  const risks: Risk[] = [];
  const hints: Record<string, string> = {};
  const add = (topic: string, status: OpsFact["status"], detail: string, at: string[] = []) => ops.push({ topic, status, detail, at });

  // the app's own source, outside tests, docs, examples and tool folders (.semgrep rules aren't app code)
  const appCode = files.filter((p) => inApp(p) && /\.(py|ts|tsx|js|mjs|go|rb)$/.test(p) && !/(^|\/)(\.[^/]+|tests?|__tests__|docs?|examples?|fixtures?|scripts)\//.test(p) && !/\.(test|spec)\.|_test\.|test_/.test(p));
  const inCode = (rx: RegExp, max = 3, server = false) => {
    const out: string[] = [];
    // server-side only, when asked: a UI's useThrottleFn isn't rate limiting
    for (const p of server ? appCode.filter((x) => !/\.(tsx|jsx)$|\/(components|hooks|client-only|client|ui|pages)\//.test(x)) : appCode) {
      const t = read(p);
      const m = rx.exec(t);
      if (m) out.push(`${p}:${t.slice(0, m.index).split("\n").length}`);
      if (out.length >= max) break;
    }
    return out;
  };
  // health check: a route, or a path served some other way (an ASGI wrapper, middleware)
  const health = entries.filter((e) => /\/(health|healthz|health-check|healthcheck|readyz|livez|ping|status)\b/i.test(e.url ?? e.label));
  const healthInCode = health.length ? [] : inCode(/["'`]\/(health|healthz|health-check|healthcheck|readyz|livez)\/?["'`]/i, 1);
  if (health.length) add("Health check", "found", health.map((e) => e.url ?? e.label).join(", "), health.map((e) => e.at));
  else if (healthInCode.length) add("Health check", "found", "served outside the routes (middleware or a server wrapper)", healthInCode);
  else if (entries.some((e) => e.kind === "route" || e.kind === "procedure")) {
    add("Health check", "missing", "No route that looks like a health check (/health, /healthz, /ready): load balancers and uptime checks need one.");
    risks.push({ severity: "medium", title: "No health check endpoint", detail: "Nothing for a load balancer or uptime monitor to call.", at: [], source: "code" });
  }

  // error tracking and tracing
  const tracker = /sentry|bugsnag|rollbar|honeybadger|raygun|appsignal|airbrake/.exec(deps)?.[0];
  if (hasHandlers.sentry || tracker) add("Error tracking", "found", tracker ? `${tracker} in the dependencies` : "Sentry is set up");
  else {
    add("Error tracking", "missing", "No error tracker (Sentry, Bugsnag, Rollbar…) in the dependencies.");
    if (ui) risks.push({ severity: "medium", title: "Errors in the browser aren't reported", detail: "No error tracker in the app's dependencies: a page that breaks for users leaves no trace on your side (the API's own errors are covered in its review).", at: [], source: "repo" });
    else risks.push({ severity: hasHandlers.any ? "medium" : "high", title: "No error tracking", detail: "Unhandled errors in production are only in logs, if anywhere.", at: [], source: "repo" });
  }
  const tracing = /opentelemetry|dd-trace|ddtrace|newrelic|elastic-apm|honeycomb|@vercel\/otel|logfire/.exec(deps)?.[0];
  add("Tracing", tracing ? "found" : "missing", tracing ? `${tracing} in the dependencies` : "No tracing library (OpenTelemetry, Datadog, New Relic…): a slow request can't be followed across services.");

  // metrics and alerts
  add("Metrics", metrics ? "found" : "missing", metrics ? `${metrics} metric or event name${metrics === 1 ? "" : "s"} emitted in code` : "No metrics or product events emitted in code.");
  add("Alerts", alertRules ? "found" : "missing", alertRules ? `${alertRules} alert rule${alertRules === 1 ? "" : "s"} (${alertTools.join(", ")})` : "No alert rules in the repo and none synced from monitoring tools (cis alerts sync).");
  // With an error tracker, its default alert (an email on a new issue) may be all there is; without one, nothing.
  if (!alertRules && !ui && (hasHandlers.sentry || tracker)) risks.push({ severity: "medium", title: "No alert rules found", detail: `Only ${tracker ?? "the error tracker"}'s defaults (often an email on a new issue) may alert anyone, and nothing watches whether requests succeed. \`cis alerts sync\` reads the rules kept in monitoring tools.`, at: [], source: "monitoring" });
  else if (!alertRules && !ui) risks.push({ severity: "high", title: "Nothing alerts anyone", detail: "No alert rules in code or connected monitoring tools, and no error tracker: a failure at launch is noticed by users first.", at: [], source: "monitoring" });

  // feature flags, rate limits
  const flags = /launchdarkly|unleash|flagsmith|growthbook|posthog|statsig|flipper|split(io|-io)|configcat|@vercel\/flags|openfeature|django-waffle|flagd/.exec(deps)?.[0];
  add("Feature flags", flags ? "found" : "missing", flags ? `${flags} in the dependencies` : "No feature-flag library: turning a feature off means a deploy.");
  hints.flags = flags ? `${flags} is in the dependencies` : "no feature-flag library found";
  const limiterDep = /rate-?limit|ratelimit|slowapi|throttl|rate-limiter|limiter|bottleneck/.exec(deps)?.[0];
  const limiterCode = limiterDep ? [] : inCode(/\b(throttl\w*|rate_?limit\w*|RateLimit\w*|rateLimit\w*)\b/, 2, true);
  const limiter = limiterDep ?? (limiterCode.length ? "in code" : undefined);
  add("Rate limiting", limiter ? "found" : "missing", limiterDep ? `${limiterDep} in the dependencies` : limiterCode.length ? "implemented in the app's code" : "No rate limiting in the dependencies or the code: sign-in and other public endpoints can be hammered.", limiterCode);
  const signIn = entries.filter((e) => (e.kind === "route" || e.kind === "procedure") && /login|sign-?in|signup|sign-?up|password|token|otp/i.test(e.url ?? e.label));
  if (!limiter && signIn.length) risks.push({ severity: "medium", title: "Sign-in endpoints have no rate limit", detail: "No rate-limiting library, and the app has sign-in or password endpoints.", at: signIn.slice(0, 3).map((e) => e.at), source: "repo" });

  // migrations and their way back
  const alembic = files.filter((p) => inApp(p) && /alembic\/versions\/[^/]+\.py$/.test(p));
  const prismaMig = files.filter((p) => inApp(p) && /migrations\/[^/]+\/migration\.sql$/.test(p));
  const django = files.filter((p) => inApp(p) && /\/migrations\/\d{4}_[^/]+\.py$/.test(p));
  if (alembic.length) {
    const noDown = alembic.filter((p) => /def downgrade\(\)[^:]*:\s*(#[^\n]*\n\s*)*(pass|\.\.\.)\s*(\n|$)/.test(read(p)));
    add("Migrations", noDown.length ? "partial" : "found", `${alembic.length} Alembic migration${alembic.length === 1 ? "" : "s"}${noDown.length ? `; ${noDown.length} with an empty downgrade` : ", each with a downgrade"}`, noDown.slice(0, 3));
    hints.migrations = noDown.length ? `${noDown.length} of ${alembic.length} Alembic migrations can't be undone` : "Alembic migrations have downgrades";
  } else if (prismaMig.length) {
    add("Migrations", "partial", `${prismaMig.length} Prisma migrations: Prisma has no down migrations, so undoing one means writing a new one`);
    hints.migrations = "Prisma migrations have no down step";
  } else if (django.length) {
    add("Migrations", "found", `${django.length} Django migrations (reversible unless they run raw SQL or code without a reverse)`);
    hints.migrations = "Django migrations";
  } else hints.migrations = "no migrations found";

  // outbound calls without a timeout (Python requests waits forever by default)
  const noTimeout: string[] = [];
  for (const p of appCode.filter((x) => x.endsWith(".py"))) {
    const t = read(p);
    if (!t.includes("requests.")) continue;
    for (const m of t.matchAll(/requests\.(get|post|put|patch|delete|head|request)\(/g)) {
      let depth = 0, i = m.index! + m[0].length - 1, end = i;
      for (; i < t.length && i < m.index! + 2000; i++) {
        if (t[i] === "(") depth++;
        else if (t[i] === ")" && --depth === 0) {
          end = i;
          break;
        }
      }
      if (!/timeout\s*=/.test(t.slice(m.index!, end))) noTimeout.push(`${p}:${t.slice(0, m.index).split("\n").length}`);
    }
  }
  if (noTimeout.length) {
    add("Outbound timeouts", "partial", `${noTimeout.length} requests call${noTimeout.length === 1 ? "" : "s"} without a timeout (requests waits forever by default)`, noTimeout.slice(0, 5));
    risks.push({ severity: "medium", title: `${noTimeout.length} outbound call${noTimeout.length === 1 ? "" : "s"} can hang forever`, detail: "Python requests has no default timeout: a slow dependency ties up a worker until it answers.", at: noTimeout.slice(0, 3), source: "code" });
  }

  // CI, deploy, runbooks, load tests
  const ci = files.filter((p) => /^\.github\/workflows\/.+\.ya?ml$|^\.gitlab-ci\.yml$|^\.circleci\/config\.yml$|^azure-pipelines\.yml$|^Jenkinsfile$/.test(p));
  const ciTests = ci.filter((p) => /\b(pytest|vitest|jest|playwright test|go test|rspec|npm (run )?test|bun (run )?test|pnpm (run )?test|yarn test|uv run.*test|run: .*test)/.test(read(p)));
  add("CI", ci.length ? (ciTests.length ? "found" : "partial") : "missing", ci.length ? `${ci.length} pipeline file${ci.length === 1 ? "" : "s"}${ciTests.length ? `, ${ciTests.length} running tests` : ", none running tests"}` : "No CI pipeline found.", (ciTests.length ? ciTests : ci).slice(0, 3));
  const deploy = files.filter((p) => /(^|\/)(Dockerfile[^/]*|docker-compose[^/]*\.ya?ml|compose[^/]*\.ya?ml|Chart\.yaml|fly\.toml|vercel\.json|netlify\.toml|render\.yaml|Procfile|serverless\.ya?ml|app\.yaml|railway\.json)$|\.tf$/.test(p));
  add("Deploy config", deploy.length ? "found" : "missing", deploy.length ? [...new Set(deploy.map((p) => basename(p)))].slice(0, 6).join(", ") : "No deploy configuration in the repo.", deploy.slice(0, 3));
  hints.deploy = deploy.length ? `deployed with ${[...new Set(deploy.map((p) => basename(p).replace(/\..*$/, "")))].slice(0, 3).join(", ")}` : "no deploy configuration in the repo";
  const runbooks = files.filter((p) => /runbook|playbook|on-?call|incident|postmortem/i.test(p) && /\.(md|mdx|txt|rst)$/.test(p));
  const owners = files.filter((p) => /(^|\/)CODEOWNERS$/.test(p));
  add("Runbooks and owners", runbooks.length ? "found" : owners.length ? "partial" : "missing", runbooks.length ? `${runbooks.length} runbook doc${runbooks.length === 1 ? "" : "s"}` : owners.length ? "CODEOWNERS, but no runbooks" : "No runbooks or CODEOWNERS in the repo.", [...runbooks, ...owners].slice(0, 3));
  const load = files.filter((p) => /locustfile|\.jmx$|artillery|gatling|(^|\/)k6\//i.test(p) || (/\.(js|ts)$/.test(p) && /from ['"]k6\/http['"]/.test(read(p).slice(0, 400))));
  add("Load tests", load.length ? "found" : "missing", load.length ? `${load.length} load test file${load.length === 1 ? "" : "s"}` : "No load tests (k6, Locust, Artillery…): capacity at launch is unknown.", load.slice(0, 3));
  hints.load = load.length ? `load tests in ${load.slice(0, 2).join(", ")}` : "no load tests in the repo";
  hints.runbooks = runbooks.length ? `runbooks: ${runbooks.slice(0, 2).join(", ")}` : "no runbooks in the repo";

  // default secrets committed
  const secretFiles = files.filter((p) => /(^|\/)\.env(\.[\w-]+)?$/.test(p) && !/example|sample|template|test/i.test(p));
  const weak: string[] = [];
  for (const p of [...secretFiles, ...files.filter((x) => inApp(x) && /(config|settings)[^/]*\.(py|ts|js)$/.test(x) && !/test/.test(x))]) {
    const t = read(p);
    t.split("\n").forEach((line, i) => {
      if (/\b\w*(SECRET|PASSWORD|PASSWD|TOKEN|API_KEY)\w*\s*(:\s*\w+\s*)?=\s*["']?(changethis|changeme|change_me|secret|password|admin|123456|default|dev-?secret)["']?\s*$/i.test(line)) weak.push(`${p}:${i + 1}`);
    });
  }
  // the code may refuse to start with them: a comparison against the placeholder followed by a raise
  let guard: string | null = null;
  // anywhere in the repo: a committed .env is shared, and so is the settings code that checks it
  for (const p of files.filter((x) => /\.(py|ts|js|mjs)$/.test(x) && !/test/i.test(x))) {
    const t = read(p);
    if (!/changethis|changeme|change_me/.test(t)) continue;
    const lines = t.split("\n");
    const i = lines.findIndex((l, k) => /(==|!=|===|!==|\bin\b)\s*["'](changethis|changeme|change_me)["']|["'](changethis|changeme|change_me)["']\s*(==|===|\bin\b)/.test(l) && lines.slice(k, k + 12).some((x) => /\b(raise|throw|process\.exit|sys\.exit)\b/.test(x)));
    if (i >= 0) {
      guard = `${p}:${i + 1}`;
      break;
    }
  }
  if (weak.length) {
    add("Default secrets", "partial", `${weak.length} secret${weak.length === 1 ? "" : "s"} with a placeholder value committed (changethis, secret…)${guard ? "; the app refuses to start with them outside development" : ": production must override them"}`, [...weak.slice(0, 4), ...(guard ? [guard] : [])]);
    if (guard) risks.push({ severity: "low", title: "Placeholder secrets are committed, and checked", detail: "Secrets with values like \"changethis\" are in the repo, but the code raises an error if they reach a deployment. Confirm every secret is covered by that check.", at: [guard, ...weak.slice(0, 2)], source: "code" });
    else risks.push({ severity: "high", title: "Placeholder secrets are committed", detail: "Secrets with values like \"changethis\" are in the repo, and nothing in the code refuses them. Confirm production sets real ones.", at: weak.slice(0, 3), source: "repo" });
  }
  hints.secrets = weak.length ? `${weak.length} placeholder secrets committed` : "no placeholder secrets found";
  void db;
  return { ops, risks, hints };
}

// ---------------------------------------------------------------- the review

/** An app and every workspace package it depends on, directly or not: what one deploy ships. */
function scopeOf(apps: views.AppRow[], app: views.AppRow): views.AppRow[] {
  const byName = new Map(apps.map((a) => [a.name, a]));
  const out: views.AppRow[] = [];
  const visit = (a: views.AppRow | undefined) => {
    if (!a || out.includes(a)) return;
    out.push(a);
    for (const d of a.dependsOn ?? []) visit(byName.get(d));
  };
  visit(app);
  return out;
}

function depsOf(root: Expanded): string[] {
  const out = new Set<string>();
  const seen = new Set<Expanded>();
  const walk = (f: Expanded) => {
    if (seen.has(f)) return;
    seen.add(f);
    const steps = (ss: Step[]) => {
      for (const s of ss) {
        for (const t of ((s as any).targets ?? []) as { kind: string; boundary?: string; pkg?: string; flow?: Expanded }[]) {
          if (t.kind === "boundary") out.add(`${t.boundary}${t.pkg ? `: ${t.pkg}` : ""}`);
          if (t.flow) walk(t.flow);
        }
        for (const b of s.k === "if" ? [s.then, s.else ?? []] : s.k === "switch" ? s.cases.map((c) => c.body) : s.k === "loop" || s.k === "returnsFn" ? [s.body] : s.k === "try" ? [s.body, s.catch?.body ?? [], s.finally ?? []] : []) steps(b);
      }
    };
    steps(f.steps);
  };
  walk(root);
  return [...out].sort();
}

const ENTRY_KINDS = new Set(["route", "procedure", "screen", "cli", "job", "tool", "handler"]);

export function buildLaunch(repo: string, db: DB, appName: string): LaunchReview {
  const { app, apps: allApps } = views.findApp(db, appName);
  const meta = getMeta(db);
  const scope = scopeOf(allApps, app);
  const rows = scope.flatMap((a) => views.entryRows(db, a.name)).filter((e) => ENTRY_KINDS.has(e.kind) && !/^(USE|ROUTE|ALL|ANY) /.test(e.label));
  // the main journey: the app's own, or the one a package it serves has (Documenso's is on its tRPC package)
  const journeyRow = scope.map((a) => current(db, "journey", `app:${a.name}`, repo)).find(Boolean) ?? null;
  const journey: { text: string; entry: string; path?: string }[] = journeyRow ? (JSON.parse(journeyRow.text).steps ?? []) : [];
  const handlers = globalHandlers(repo, db);
  const monitors = loadMonitors(db);
  const rules = [...findRules(repo), ...(monitors?.rules ?? [])];
  const nonTest = (db.prepare("SELECT path FROM files WHERE is_test = 0").all() as { path: string }[]).map((r) => r.path);
  const emitted = emittedNames(repo, nonTest);
  const am = matchAlerts(rules, emitted);
  const watchedAt = new Set(am.rules.flatMap((x) => x.feeds.map((f) => f.at)));
  const errorsWatched = rules.some((r) => r.errors);
  const shots = new Map(loadShots(repo).map((s) => [`${s.app}\t${s.label}\t${s.path}`, s] as const));
  const guardMiss = scope.flatMap((a) => missingGuards(repo, db, { app: a.name }));
  const prefix = "";
  // the app's files and its packages': the root app (dir "") doesn't take in the other apps'
  const inApp = (p: string) => scope.some((a) => views.pathInApp(allApps, a, p));

  const entries: EntryReview[] = [];
  for (const e of rows) {
    const flow = e2eFlowSync(repo, db, e, 3, 120);
    if (!flow) continue;
    const rd = readinessOfFlow(db, flow, e.kind, handlers);
    const drawn = current(db, "chart", chartKey(db, e.app, e.label, e.path), repo);
    const says = (drawn ? parseChart(drawn.text)?.summary : null) ?? flow.root.summary ?? null;
    const silent = rd.failures.filter((f) => !f.observed && !f.expected && !f.handledLocally);
    const within = (at: string) => {
      const i = at.lastIndexOf(":");
      const p = at.slice(0, i), l = Number(at.slice(i + 1));
      return rd.fns.some((f) => f.path === p && l >= f.start && l <= f.end);
    };
    const sh: Shot | undefined = shots.get(`${e.app}\t${e.label}\t${e.path}`);
    const step = journey.findIndex((s) => s.entry === e.label && (!s.path || s.path === e.path));
    entries.push({
      label: e.label,
      url: e.url,
      kind: e.kind,
      at: `${e.path}:${e.line}`,
      says,
      step: step >= 0 ? step : null,
      tests: { functions: rd.tested.functions, withTests: rd.tested.withTests, e2e: rd.e2eTests.length },
      failures: { total: rd.failures.length, unreported: silent.length, expected: rd.failures.filter((f) => f.expected).length, examples: silent.slice(0, 3).map((f) => ({ what: f.what, at: f.at })) },
      success: rd.successSignal,
      alerted: { errors: errorsWatched, success: [...watchedAt].some(within) },
      guards: guardMiss.filter((g) => g.entry === e.label && g.path === e.path).map((g) => g.guard),
      live: sh ? { status: sh.status, ok: sh.ok, image: sh.image ?? null, note: sh.note ?? null, console: sh.console?.length ?? 0 } : null,
      deps: depsOf(flow.root),
    });
  }
  const name = (e: EntryReview) => e.url ?? e.label;
  const onJourney = (e: EntryReview) => e.step !== null;

  // ---- risks, worst first
  const risks: Risk[] = [];
  for (const e of entries) {
    if (e.failures.unreported) risks.push({ severity: onJourney(e) ? "high" : "medium", title: `${name(e)}: ${e.failures.unreported} way${e.failures.unreported === 1 ? "" : "s"} to fail that nothing reports`, detail: `No log, error report or handler sees ${e.failures.unreported === 1 ? "it" : "them"}: ${e.failures.examples.map((x) => x.what).join("; ")}`, at: e.failures.examples.map((x) => x.at), source: "code" });
    // a candidate (about a quarter were real when tuned on open-source repos): medium until someone confirms it
    for (const g of e.guards) risks.push({ severity: "medium", title: `${name(e)} may lack a guard its siblings have`, detail: `No "${g}", which most endpoints next to it have. Confirm it's meant to be open to everyone who can call it.`, at: [e.at], source: "code" });
    if (onJourney(e) && e.tests.functions && !e.tests.withTests && !e.tests.e2e) risks.push({ severity: "medium", title: `Step ${e.step! + 1} (${name(e)}) has no tests`, detail: `No test reaches any of its ${e.tests.functions} function${e.tests.functions === 1 ? "" : "s"}.`, at: [e.at], source: "code" });
    if (e.live && e.live.status !== null && e.live.status >= 500) risks.push({ severity: "high", title: `${name(e)} answered ${e.live.status}`, detail: e.live.note ?? "Server error on a live check.", at: [e.at], source: "live" });
    else if (e.live && e.live.console) risks.push({ severity: "medium", title: `${name(e)} logs ${e.live.console} browser error${e.live.console === 1 ? "" : "s"}`, detail: "Console errors on a live check.", at: [e.at], source: "live" });
  }
  const unmeasured = entries.filter((e) => onJourney(e) && e.success !== "metric" && e.success !== "event").sort((a, b) => a.step! - b.step!);
  if (unmeasured.length) {
    const all = unmeasured.length === journey.length;
    risks.push({ severity: "medium", title: all ? "No step of the main journey measures success" : `Success isn't measured at step${unmeasured.length === 1 ? "" : "s"} ${unmeasured.map((e) => e.step! + 1).join(", ")}`, detail: `Nothing emits a metric or event when ${unmeasured.map((e) => name(e)).join(", ")} work${unmeasured.length === 1 ? "s" : ""}: if one quietly stopped working (a broken form, a dependency returning empty), nothing would alert.`, at: unmeasured.slice(0, 4).map((e) => e.at), source: "code" });
  }
  for (const r of races(repo, db, prefix).filter((x) => inApp(x.path)).slice(0, 10)) risks.push({ severity: "medium", title: `${r.name}: two requests at once can both pass a check`, detail: `Reads (${r.read}), checks (${r.check}), then writes (${r.write}) without a lock: ${r.kind === "duplicate" ? "a duplicate can be created" : r.kind === "lost-update" ? "one change can be lost" : "a status change can happen twice"}.`, at: [`${r.path}:${r.readLine}`, `${r.path}:${r.writeLine}`], source: "code" });
  for (const l of leaks(repo, db, prefix).filter((x) => inApp(x.path)).slice(0, 10)) risks.push({ severity: "low", title: `${l.name}: ${l.what} is left set on one path`, detail: `Set at line ${l.setLine}, not undone when it ${l.exit === "await-fails" ? "fails while waiting" : l.exit === "throw" ? "throws" : "returns early"} at line ${l.exitLine}.`, at: [`${l.path}:${l.setLine}`, `${l.path}:${l.exitLine}`], source: "code" });
  const own = handlers.filter((h) => inApp(h.path)); // the backend's Sentry doesn't see the frontend's errors
  if (!own.length && entries.some((e) => e.kind !== "screen")) risks.push({ severity: "medium", title: "No global error handler that reports errors", detail: "Errors a request doesn't catch aren't sent anywhere by a framework-level handler.", at: [], source: "code" });

  const metricsEmitted = new Set(emitted.filter((x) => x.kind !== "log").map((x) => x.name)).size;
  const ops = opsOf(repo, db, inApp, entries, { sentry: own.some((h) => h.kind === "sentry"), any: own.length > 0 }, rules.length, [...new Set(rules.map((r) => r.tool))], metricsEmitted);
  risks.push(...ops.risks);
  // ---- requirements: agreed outcomes for these flows, and whether the evidence shows them
  let requirements: LaunchReview["requirements"] = null;
  {
    const { coverage, loadReqs } = reqsMod;
    if (loadReqs(repo).length) {
      const cov = coverage(repo, db);
      const inScope = (a: string) => scope.some((x) => x.name === a);
      const flows = cov.flows.filter((f) => inScope(f.app) && entries.some((e) => e.label === f.label && e.at.startsWith(f.path + ":")));
      const reqs = cov.reqs.filter((r) => r.flowsFound.some((x) => inScope(x.app)) || (r.app && inScope(r.app)));
      requirements = {
        reqs: reqs.map((r) => ({ id: r.id, title: r.title, status: r.status, verified: r.verified, criteria: r.criteria.length, failing: r.failing, drift: r.drift, path: r.path })),
        flows: flows.length,
        covered: flows.filter((f) => f.covered).length,
        uncovered: flows.filter((f) => !f.covered).map((f) => f.name),
      };
      for (const r of reqs.filter((x) => x.status !== "rejected")) {
        for (const c of r.criteria.filter((x) => x.state === "failing")) risks.push({ severity: "high", title: `${r.id}/${c.id} fails: ${c.text}`, detail: c.evidence.filter((e) => e.ok === false).map((e) => e.text).join("; ") || "Its evidence shows it doesn't hold.", at: c.evidence.filter((e) => e.at).map((e) => e.at!).slice(0, 2), source: "code" });
        const unv = r.criteria.filter((x) => x.state === "unverified");
        if (unv.length && (r.status === "confirmed" || r.status === "changed")) risks.push({ severity: "medium", title: `${r.id} ${r.title}: ${unv.length} criteri${unv.length === 1 ? "on" : "a"} not verified`, detail: unv.map((c) => `${c.id} ${c.text}`).join("; "), at: [r.path], source: "code" });
        if (r.drift) risks.push({ severity: "medium", title: `${r.id} ${r.title}: its code changed since it was confirmed`, detail: "The flows it governs changed after people agreed to it. Check the requirement still describes what the code does, and confirm it again.", at: [r.path], source: "code" });
        if (r.status === "changed") risks.push({ severity: "medium", title: `${r.id} ${r.title}: changed, not yet confirmed as built`, detail: "The requirement was edited; the code may not follow it yet.", at: [r.path], source: "code" });
      }
      const drafts = reqs.filter((r) => r.status === "inferred" || r.status === "proposed");
      if (drafts.length) risks.push({ severity: "low", title: `${drafts.length} requirement${drafts.length === 1 ? "" : "s"} nobody has confirmed`, detail: drafts.map((r) => `${r.id} ${r.title}`).join("; "), at: drafts.slice(0, 3).map((r) => r.path), source: "model" });
      if (requirements.uncovered.length) risks.push({ severity: "medium", title: `${requirements.uncovered.length} of ${flows.length} flows have no agreed requirement`, detail: `Nobody has said what these should do: ${requirements.uncovered.slice(0, 6).join(", ")}${requirements.uncovered.length > 6 ? "…" : ""}`, at: [], source: "code" });
    }
  }
  const order: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  risks.sort((a, b) => order[a.severity] - order[b.severity]);

  // ---- external dependencies
  const depCount = new Map<string, number>();
  for (const e of entries) for (const d of e.deps) depCount.set(d, (depCount.get(d) ?? 0) + 1);
  const deps = [...depCount].map(([n, c]) => ({ name: n, entries: c })).sort((a, b) => b.entries - a.entries);

  // ---- questions only an owner can answer
  const pd = monitors?.services.filter((s) => s.tool === "pagerduty").length ?? 0;
  const questions: Question[] = [
    { topic: "Capacity", question: "What traffic is expected at launch and at peak, and what has the app been tested at?", hint: ops.hints.load },
    { topic: "Rollback", question: "How is a bad release undone, and how long does it take? Can the database change be undone too?", hint: `${ops.hints.deploy}; ${ops.hints.migrations}` },
    { topic: "On-call", question: "Who is paged when something breaks, and what do they look at first?", hint: `${rules.length ? `${rules.length} alert rules` : "no alert rules found"}${pd ? `, ${pd} PagerDuty services` : ""}; ${ops.hints.runbooks}` },
    { topic: "Dependencies", question: `What happens when each dependency is slow or down${deps.length ? ` (${deps.slice(0, 4).map((d) => d.name).join(", ")})` : ""}? Are there timeouts, retries and a fallback?`, hint: deps.length ? `${deps.length} external dependenc${deps.length === 1 ? "y" : "ies"} reached from entry points` : "no external calls found on the flows" },
    { topic: "Data", question: "Is data backed up, has a restore been tested, and how long is personal data kept?", hint: deps.some((d) => d.name.startsWith("database")) ? "the flows write to a database" : "no database calls found on the flows" },
    { topic: "Rollout", question: "Is the launch gradual (a flag, a percentage, a beta group), and what would make you stop it?", hint: ops.hints.flags },
    { topic: "Security", question: "Has access control been reviewed for every endpoint that changes data?", hint: `${guardMiss.length} endpoint${guardMiss.length === 1 ? "" : "s"} lack a guard their siblings have` },
    { topic: "Configuration", question: "Does production set every secret and setting, and does the app refuse to start without them?", hint: ops.hints.secrets },
  ];

  // ---- verdict
  const high = risks.filter((r) => r.severity === "high"), medium = risks.filter((r) => r.severity === "medium");
  const verdict: LaunchReview["verdict"] = high.length ? "not ready" : medium.length ? "ready with risks" : "ready";
  const why = high.length ? high.slice(0, 4).map((r) => r.title) : medium.slice(0, 4).map((r) => r.title);

  const fns = entries.reduce((s, e) => s + e.tests.functions, 0), withTests = entries.reduce((s, e) => s + e.tests.withTests, 0);
  const live = entries.filter((e) => e.live && e.live.status !== null);
  return {
    app: app.name,
    kind: app.kind,
    says: (journeyRow ? JSON.parse(journeyRow.text).summary : null) ?? (app.dir ? (current(db, "module", app.dir)?.text ?? null) : null),
    head: (meta.head ?? "").slice(0, 7),
    date: new Date().toISOString().slice(0, 10),
    verdict,
    why,
    journey: journey.map((s) => ({ text: s.text, entry: s.entry, review: entries.find((e) => e.label === s.entry && (!s.path || e.at.startsWith(s.path + ":"))) ?? null })),
    entries,
    risks,
    ops: ops.ops,
    deps,
    questions,
    requirements,
    numbers: {
      entries: entries.length,
      testedPct: fns ? Math.round((100 * withTests) / fns) : 0,
      unreportedFlows: entries.filter((e) => e.failures.unreported).length,
      measured: entries.filter((e) => e.success === "metric" || e.success === "event").length,
      alertRules: rules.length,
      live: live.length,
      liveFailed: live.filter((e) => !e.live!.ok).length,
    },
  };
}

/** Apps with entry points a launch review is about: routes, procedures, pages, commands, jobs. */
/**
 * Apps a launch is about: deployables (no other app depends on them) that people or other services reach (pages,
 * routes, procedures), counting the packages they ship. Scripts and CLIs on request.
 */
export function launchApps(db: DB): string[] {
  const apps = views.appRows(db);
  const used = new Set(apps.flatMap((a) => a.dependsOn ?? []));
  const reached = new Set((db.prepare("SELECT DISTINCT app FROM entries WHERE kind IN ('route', 'procedure', 'screen')").all() as { app: string }[]).map((r) => r.app));
  // apps, not libraries: a test package that depends on the code isn't something you launch
  return apps.filter((a) => a.kind !== "library" && !used.has(a.name) && scopeOf(apps, a).some((x) => reached.has(x.name))).map((a) => a.name).sort();
}

// ---------------------------------------------------------------- Markdown

const SOURCE: Record<Source, string> = { code: "code", monitoring: "monitoring", live: "live check", model: "model", repo: "repo" };
const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const tick = (s: string) => "`" + s.replace(/`/g, "'") + "`";

export function renderLaunch(r: LaunchReview, images: Map<string, string>): string {
  const L: string[] = [];
  const n = r.numbers;
  L.push(`# Launch readiness: ${r.app}`, "");
  L.push(`> Drafted by codeistory from the code at ${r.head || "the working tree"} on ${r.date}. Each claim says where it came from: **code** (read from the source), **monitoring** (alert rules), **live check** (\`cis shots\` against the running app), **model** (written by a model and checked against the lines it cites), **repo** (files in the repository). Open questions need someone who knows; nothing there is guessed.`, "");
  if (r.says) L.push(`**What it is:** ${r.says} *(model)*`, "");
  L.push(`## Verdict: ${r.verdict === "not ready" ? "Not ready" : r.verdict === "ready with risks" ? "Ready with risks" : "Ready"}`, "");
  if (r.why.length) {
    L.push(r.verdict === "not ready" ? "Fix these first:" : "Accept or fix:", "");
    for (const w of r.why) L.push(`- ${w}`);
    L.push("");
  }
  L.push("| | |", "|---|---|");
  L.push(`| Entry points | ${n.entries} |`);
  L.push(`| Functions on their flows with tests | ${n.testedPct}% |`);
  L.push(`| Entry points with failures nothing reports | ${n.unreportedFlows} |`);
  L.push(`| Entry points whose success is measured | ${n.measured} of ${n.entries} |`);
  L.push(`| Alert rules | ${n.alertRules} |`);
  L.push(`| Live checks | ${n.live ? `${n.live} taken, ${n.liveFailed} failed` : "none (run \`cis shots\` with the app running)"} |`);
  L.push("");

  if (r.requirements) {
    const q = r.requirements;
    L.push("## Requirements", "", `${q.covered} of ${q.flows} flows are covered by a requirement people confirmed.`, "");
    L.push("| Requirement | Status | Criteria verified |", "|---|---|---|");
    for (const x of q.reqs) L.push(`| ${x.id} ${esc(x.title)} | ${x.status}${x.drift ? ", code changed since" : ""} | ${x.failing ? `**${x.verified}/${x.criteria}, ${x.failing} failing**` : `${x.verified}/${x.criteria}`} |`);
    L.push("");
    if (q.uncovered.length) L.push(`No agreed requirement: ${q.uncovered.map(tick).join(", ")}`, "");
  }
  L.push("## Top risks", "");
  if (!r.risks.length) L.push("None found in the code, the repo or the live checks.", "");
  else {
    L.push("| | Risk | Evidence | From |", "|---|---|---|---|");
    for (const k of r.risks.slice(0, 25)) L.push(`| ${k.severity === "high" ? "🔴 High" : k.severity === "medium" ? "🟠 Medium" : "⚪ Low"} | **${esc(k.title)}**<br>${esc(k.detail)} | ${k.at.map(tick).join("<br>") || "—"} | ${SOURCE[k.source]} |`);
    if (r.risks.length > 25) L.push("", `…and ${r.risks.length - 25} more (low).`);
    L.push("");
  }

  const entryBlock = (e: EntryReview) => {
    const out: string[] = [];
    if (e.says) out.push(`${e.says} *(model)*`, "");
    const img = e.live?.image ? images.get(e.live.image) : null;
    if (img) out.push(`![${esc(e.url ?? e.label)}](${img})`, "");
    out.push("| | |", "|---|---|");
    out.push(`| Where | ${tick(e.url ?? e.label)} at ${tick(e.at)} |`);
    out.push(`| Tests | ${e.tests.functions ? `${e.tests.withTests} of ${e.tests.functions} functions reached by a test` : "no functions of its own"}${e.tests.e2e ? `; ${e.tests.e2e} end-to-end test${e.tests.e2e === 1 ? "" : "s"}` : ""} |`);
    out.push(`| Failures | ${e.failures.total ? `${e.failures.total} ways to fail; ${e.failures.unreported ? `**${e.failures.unreported} reported by nothing**` : "all reported"}${e.failures.expected ? `; ${e.failures.expected} expected (4xx)` : ""}` : "none"} |`);
    out.push(`| Success signal | ${e.success === "metric" ? "a metric" : e.success === "event" ? "a product event" : e.success === "log" ? "only a log line" : "**none**"} |`);
    out.push(`| Alerts | errors ${e.alerted.errors ? "watched" : "**not watched**"}; success ${e.alerted.success ? "watched" : "not watched"} |`);
    if (e.guards.length) out.push(`| Guards | **missing ${e.guards.map((g) => `"${esc(g)}"`).join(", ")}** that its siblings have |`);
    if (e.live) out.push(`| Live check | ${e.live.status ?? "not taken"}${e.live.ok ? " ✓" : ""}${e.live.console ? `; ${e.live.console} console errors` : ""}${e.live.note ? `; ${esc(e.live.note)}` : ""} |`);
    if (e.deps.length) out.push(`| Leaves the code | ${e.deps.map(esc).join(", ")} |`);
    out.push("");
    for (const x of e.failures.examples) out.push(`- Unreported: ${tick(x.what)} at ${tick(x.at)}`);
    if (e.failures.examples.length) out.push("");
    return out;
  };
  if (r.journey.length) {
    L.push("## The main journey", "");
    L.push(`${r.journey.map((s) => s.text).join(" → ")} *(model)*`, "");
    r.journey.forEach((s, i) => {
      L.push(`### ${i + 1}. ${s.text}`, "");
      if (s.review) L.push(...entryBlock(s.review));
      else L.push(`Entry point ${tick(s.entry)} wasn't found in this app.`, "");
    });
  }

  L.push("## Every entry point", "");
  L.push("| Entry point | Tests | Unreported failures | Success | Live |", "|---|---|---|---|---|");
  for (const e of [...r.entries].sort((a, b) => (a.step ?? 99) - (b.step ?? 99) || b.failures.unreported - a.failures.unreported)) {
    L.push(`| ${tick(e.url ?? e.label)}${e.step !== null ? ` (step ${e.step + 1})` : ""} | ${e.tests.functions ? `${e.tests.withTests}/${e.tests.functions}` : "—"}${e.tests.e2e ? " + e2e" : ""} | ${e.failures.unreported || "—"} | ${e.success ?? "none"} | ${e.live ? (e.live.status ?? "—") + (e.live.ok ? " ✓" : "") : "—"} |`);
  }
  L.push("");

  L.push("## How it's run", "", "| | Status | Detail |", "|---|---|---|");
  for (const o of r.ops) L.push(`| ${o.topic} | ${o.status === "found" ? "✓ found" : o.status === "partial" ? "◐ partly" : "✗ missing"} | ${esc(o.detail)}${o.at.length ? `<br>${o.at.map(tick).join(", ")}` : ""} |`);
  L.push("");

  if (r.deps.length) {
    L.push("## External dependencies", "", "What the entry points reach outside the code (read from their flows).", "", "| Dependency | Entry points |", "|---|---|");
    for (const d of r.deps) L.push(`| ${esc(d.name)} | ${d.entries} |`);
    L.push("");
  }

  L.push("## Open questions for the owner", "", "The code can't answer these. What it suggests is in italics.", "");
  for (const q of r.questions) L.push(`- [ ] **${q.topic}:** ${q.question}<br>*${q.hint}*`);
  L.push("");

  L.push("## How this was checked", "");
  L.push("- **Verdict:** not ready if any risk is high (a failure on the main journey that nothing reports, a server error on a live check, placeholder secrets nothing checks, no error tracking or alerts at all); ready with risks if any is medium; otherwise ready.");
  L.push("- **Failures** are the throws and error returns on each entry's flow, three calls deep; \"reported\" means logged at error level, sent to an error tracker, or caught by a framework handler that does. 4xx answers are expected, not alerts.");
  L.push("- **Edge cases** (races, missing guards, state left set) are candidates found by checks tuned on open-source repos; each needs a reader's confirmation.");
  L.push("- **Not checked:** performance, infrastructure outside the repo, third-party services' own reliability, and anything a test can't see without running the app.");
  L.push("");
  return L.join("\n");
}

// ---------------------------------------------------------------- HTML (the same document, styled, one file)

function mdToHtml(md: string): string {
  const inline = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/&lt;br&gt;/g, "<br>")
      .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img alt="$1" src="$2">')
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/\*([^*]+)\*/g, "<i>$1</i>")
      .replace(/\\\|/g, "|");
  const out: string[] = [];
  const lines = md.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^# /.test(l)) out.push(`<h1>${inline(l.slice(2))}</h1>`);
    else if (/^## /.test(l)) out.push(`<h2>${inline(l.slice(3))}</h2>`);
    else if (/^### /.test(l)) out.push(`<h3>${inline(l.slice(4))}</h3>`);
    else if (/^> /.test(l)) out.push(`<p class="note">${inline(l.slice(2))}</p>`);
    else if (/^\|/.test(l)) {
      const rows: string[] = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(lines[i++]);
      i--;
      const cells = (r: string) => r.replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim());
      const head = cells(rows[0]);
      const body = rows.slice(2).map(cells);
      const blank = head.every((h) => !h);
      out.push(`<table>${blank ? "" : `<thead><tr>${head.map((h) => `<th>${inline(h)}</th>`).join("")}</tr></thead>`}<tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
    } else if (/^- /.test(l)) {
      const items: string[] = [];
      while (i < lines.length && /^- /.test(lines[i])) items.push(lines[i++].slice(2));
      i--;
      out.push(`<ul>${items.map((x) => `<li>${inline(x.replace(/^\[ \] /, '<input type="checkbox"> ')).replace(/&lt;input type="checkbox"&gt;/, '<input type="checkbox">')}</li>`).join("")}</ul>`);
    } else if (l.trim()) out.push(`<p>${inline(l)}</p>`);
  }
  return out.join("\n");
}

export function launchHtml(r: LaunchReview, md: string): string {
  const tone = r.verdict === "not ready" ? "bad" : r.verdict === "ready with risks" ? "warn" : "good";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Launch readiness: ${r.app.replace(/</g, "&lt;")}</title>
<style>
:root { --bg: #f6f7f9; --panel: #fff; --ink: #16191d; --muted: #6a717b; --line: #e4e7eb; --soft: #f0f2f5; --bad: #c2410c; --warn: #a16207; --good: #15803d; --accent: #2563eb; }
@media (prefers-color-scheme: dark) { :root { --bg: #0f1114; --panel: #171a1e; --ink: #e8eaed; --muted: #8b929b; --line: #2a2f36; --soft: #1f2328; --bad: #ff8a5c; --warn: #e3b341; --good: #4cc37a; --accent: #7aa7ff; } }
body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 980px; margin: 0 auto; padding: 40px 32px 80px; background: var(--panel); min-height: 100vh; box-shadow: 0 0 0 1px var(--line); }
h1 { font-size: 30px; letter-spacing: -.02em; margin: 0 0 12px; }
h2 { font-size: 20px; margin: 40px 0 12px; padding-top: 18px; border-top: 1px solid var(--line); }
h2:first-of-type { border-top: 0; }
h3 { font-size: 16px; margin: 28px 0 8px; }
p.note { color: var(--muted); font-size: 13.5px; border-left: 3px solid var(--line); padding-left: 12px; }
table { border-collapse: collapse; width: 100%; margin: 8px 0 16px; font-size: 14px; }
th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-size: 12px; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); }
td:first-child { white-space: nowrap; color: var(--muted); }
code { font: 12.5px ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--soft); padding: 1px 5px; border-radius: 4px; word-break: break-word; }
img { max-width: 100%; border: 1px solid var(--line); border-radius: 8px; margin: 6px 0; }
ul { padding-left: 22px; } li { margin: 6px 0; }
.verdict { display: inline-block; padding: 4px 14px; border-radius: 99px; font-weight: 650; font-size: 14px; margin-bottom: 6px; }
.verdict.bad { background: color-mix(in srgb, var(--bad) 14%, transparent); color: var(--bad); }
.verdict.warn { background: color-mix(in srgb, var(--warn) 14%, transparent); color: var(--warn); }
.verdict.good { background: color-mix(in srgb, var(--good) 14%, transparent); color: var(--good); }
@media print { body { background: #fff; } main { box-shadow: none; } }
</style></head><body><main>
<div class="verdict ${tone}">${r.verdict === "not ready" ? "Not ready" : r.verdict === "ready with risks" ? "Ready with risks" : "Ready"}</div>
${mdToHtml(md)}
</main></body></html>`;
}

/** Write review.md and review.html for an app, with the screenshots they show copied beside them. */
export function writeLaunch(repo: string, r: LaunchReview, outDir: string): { md: string; html: string } {
  const slug = r.app.replace(/[^\w.-]+/g, "-").replace(/^-|-$/g, "") || "app";
  const dir = join(outDir, slug);
  mkdirSync(join(dir, "img"), { recursive: true });
  const images = new Map<string, string>();
  for (const e of r.entries) {
    const img = e.live?.image;
    if (!img || images.has(img)) continue;
    const src = join(repo, SHOTS_DIR, img);
    if (!existsSync(src)) continue;
    copyFileSync(src, join(dir, "img", img));
    images.set(img, `img/${img}`);
  }
  const md = renderLaunch(r, images);
  const mdPath = join(dir, "launch-readiness.md");
  const htmlPath = join(dir, "launch-readiness.html");
  writeFileSync(mdPath, md);
  writeFileSync(htmlPath, launchHtml(r, md));
  return { md: mdPath, html: htmlPath };
}
