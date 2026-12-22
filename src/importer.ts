/**
 * Import in the app (#72): an existing project, read into outcomes in three steps.
 *   map      what codeistory found (apps, flows, test suites, captures, dev servers, trackers, the coding agent,
 *            monitoring), and the drafts with how many of their criteria the existing tests already prove
 *   clarify  the questions only the owner can answer (questions.ts); drafts nobody asked about whose proof is
 *            green are confirmed together, so 40 confirm clicks become the few real decisions
 *   result   the outcomes with their proof, and the work the answers made: fixes and tests to add, handed to
 *            Claude Code one requirement at a time
 * Nothing found missing blocks: each says how to connect it.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { claudeBin } from "./builder.ts";
import { coverage, flowsOfRepo, loadReqs, setStatus } from "./reqs.ts";
import { loadConfig, loadShots, CONFIG_FILE } from "./shots.ts";
import { appLines, testRunners } from "./stack.ts";
import type { DB } from "./store.ts";
import * as views from "./views.ts";
import { suites, TESTS_FILE, runTests, testsFor } from "./watch.ts";

export interface Found {
  key: "code" | "tests" | "captures" | "servers" | "trackers" | "agent" | "monitoring";
  title: string;
  detail: string;
  ok: boolean;
  hint: string | null; // how to connect it, when it isn't
}
export interface ImportView {
  found: Found[];
  drafts: { id: string; title: string; proved: number; of: number; asked: boolean }[];
  reqs: number;
  confirmed: number;
  criteria: { proved: number; of: number };
  confirmable: string[]; // drafts nobody asked about, every criterion proved
}

async function reachable(url: string): Promise<boolean> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 800);
    const r = await fetch(url, { signal: ac.signal, redirect: "manual" });
    clearTimeout(t);
    return r.status > 0;
  } catch {
    return false;
  }
}

export async function importView(repo: string, db: DB, opts: { app?: string; env?: NodeJS.ProcessEnv } = {}): Promise<ImportView> {
  const env = opts.env ?? process.env;
  const apps = views.appRows(db);
  const flows = flowsOfRepo(db);
  const reqs = loadReqs(repo);
  const cov = reqs.length ? coverage(repo, db, { app: opts.app }) : null;
  const found: Found[] = [];
  const fns = (db.prepare("SELECT COUNT(*) AS n FROM functions").get() as { n: number }).n;
  // the main app first; a folder of small functions as one line ("12 Supabase functions")
  const screens = (n: string) => (db.prepare("SELECT COUNT(*) AS n FROM entries WHERE app = ? AND kind = 'screen'").get(n) as { n: number }).n;
  const lines = appLines(apps.map((a: any) => ({ name: a.name, dir: a.dir ?? "", files: a.files ?? 0, functions: a.functions ?? 0 })), screens);
  found.push({ key: "code", title: `${lines.length} app${lines.length === 1 ? "" : "s"}, ${flows.length} flows`, detail: `${lines.map((l) => l.label).slice(0, 4).join(", ")}${lines.length > 4 ? ", …" : ""} · ${fns} functions`, ok: flows.length > 0, hint: flows.length ? null : "No routes, pages or handlers found: is this the repo's root?" });

  const testFiles = (db.prepare("SELECT path FROM files WHERE is_test = 1").all() as { path: string }[]).map((r) => r.path);
  const ss = suites(repo, testFiles);
  const ran = cov?.totals.testsRun ?? null;
  // which runner, read from the project (test script, dependencies, pytest config, Gradle, Xcode test targets)
  const runners = testRunners(repo, apps.map((a: any) => a.dir ?? ""));
  const missing = runners.filter((r) => r.installed === false);
  found.push({
    key: "tests",
    title: `${testFiles.length} test file${testFiles.length === 1 ? "" : "s"}`,
    detail: runners.length
      ? `${runners.map((r) => `${r.name}${r.root !== "." ? ` in ${r.root}` : ""}`).join(", ")}${missing.length ? ` · ${missing.map((r) => r.name).join(", ")} not installed here` : ran ? ` · last run ${ran.slice(0, 10)}` : " · not run yet"}`
      : ss.length ? `${[...new Set(ss.map((s) => s.kind))].join(", ")}` : testFiles.length ? "runner unknown" : "none yet",
    ok: ss.length > 0 || runners.some((r) => r.installed !== false),
    hint: missing.length ? `Install the dependencies (${missing.map((r) => r.how).join("; ")}), or say how to run them in ${TESTS_FILE}` : runners.length || ss.length ? null : testFiles.length ? `Say how to run them in ${TESTS_FILE}` : "Tests the agent writes will prove the criteria",
  });

  const shots = loadShots(repo);
  const cfg = loadConfig(repo);
  // a SwiftUI / Compose app can't be screenshotted by a browser: its UI tests' screenshots are the captures
  const paths = (db.prepare("SELECT path FROM files").all() as { path: string }[]).map((r) => r.path);
  const native = paths.filter((p) => /\.(swift|kts?)$/.test(p)).length > paths.filter((p) => /\.[jt]sx?$|\.py$/.test(p)).length;
  if (native) {
    const fromTests = shots.filter((s) => s.source === "tests");
    const n = fromTests.reduce((a, s) => a + (s.gallery?.length ?? 0), 0);
    found.push({ key: "captures", title: fromTests.length ? `${n} screenshot${n === 1 ? "" : "s"} of ${fromTests.length} screen${fromTests.length === 1 ? "" : "s"}` : "No screenshots yet", detail: "from your UI tests (XCUITest, Android tests)", ok: fromTests.length > 0, hint: fromTests.length ? null : "Run cis shots --from <the folder your UI tests save screenshots to>; no dev server needed" });
  } else found.push({ key: "captures", title: `${shots.filter((s) => s.kind === "screen").length} pages, ${shots.filter((s) => s.kind === "api").length} responses captured`, detail: cfg ? "from the running app" : "no capture setup yet", ok: shots.length > 0, hint: shots.length ? null : cfg ? "Start the dev server, then Capture" : `cis shots writes ${CONFIG_FILE}` });

  const urls = Object.entries(cfg?.apps ?? {});
  const up = await Promise.all(urls.map(async ([a, u]) => [a, u, await reachable(u)] as const));
  if (!native) found.push({ key: "servers", title: up.some((x) => x[2]) ? `Dev server${up.filter((x) => x[2]).length === 1 ? "" : "s"} running` : "No dev server running", detail: up.length ? up.map(([a, u, ok]) => `${a} ${u}${ok ? "" : " (down)"}`).join(" · ") : "used for screenshots and responses", ok: up.some((x) => x[2]), hint: up.some((x) => x[2]) ? null : "Start it to capture pages; nothing else needs it" });

  try {
    const T = await import("./trackers.ts");
    const s = T.sourcesOf(repo, env);
    const ready = s.found.filter((x) => x.ready);
    const configured = s.sources.length;
    const inFile = !!T.loadSources(repo);
    found.push({
      key: "trackers",
      title: configured || ready.length ? [...new Set([...s.sources.map((x) => x.type), ...ready.map((x) => x.source.type)])].join(", ") : s.found.length ? `${s.found.map((x) => x.source.type).join(", ")} found` : "No tracker found",
      detail: inFile ? "read and written on each sync" : configured ? "found from the remote and your login: cis reqs sync reads it" : s.found.length ? s.found.map((x) => x.why).join("; ") : "requirements live in reqs/ only",
      ok: configured > 0 || ready.length > 0,
      hint: configured || ready.length ? null : s.found.find((x) => !x.ready)?.need ? `Set ${s.found.find((x) => !x.ready)!.need}` : null,
    });
  } catch {}

  const bin = claudeBin(env);
  found.push({ key: "agent", title: bin ? "Claude Code" : "No coding agent", detail: bin ? "drafts requirements and builds them, with your own login" : "drafting and building need it", ok: !!bin, hint: bin ? null : "Install Claude Code (claude.com/claude-code)" });

  let rules = 0;
  try {
    const { findRules } = await import("./alerts.ts");
    const { loadMonitors } = await import("./monitors.ts");
    rules = findRules(repo).length + (loadMonitors(db)?.rules.length ?? 0);
  } catch {}
  found.push({ key: "monitoring", title: rules ? `${rules} alert rule${rules === 1 ? "" : "s"}` : "No alerts found", detail: rules ? "matched to what each flow emits" : "in code or in a monitoring tool", ok: rules > 0, hint: rules ? null : "cis alerts sync reads Sentry, Datadog, Grafana and others" });

  const { questions } = await import("./questions.ts");
  const qs = reqs.length ? questions(repo, db, { app: opts.app }) : [];
  const asked = new Set(qs.flatMap((q) => [q.req, q.criterion?.split("/")[0]]).filter(Boolean) as string[]);
  const proofOf = (id: string) => {
    const r = cov?.reqs.find((x) => x.id === id);
    return { proved: r?.verified ?? 0, of: r?.criteria.length ?? 0 };
  };
  const drafts = reqs.filter((r) => r.status === "inferred").map((r) => ({ id: r.id, title: r.title, ...proofOf(r.id), asked: asked.has(r.id) }));
  const live = cov?.reqs.filter((r) => r.status !== "rejected") ?? [];
  return {
    found,
    drafts,
    reqs: live.length,
    confirmed: live.filter((r) => r.status === "confirmed").length,
    criteria: { proved: live.reduce((n, r) => n + r.verified, 0), of: live.reduce((n, r) => n + r.criteria.length, 0) },
    confirmable: drafts.filter((d) => !d.asked && d.of > 0 && d.proved === d.of).map((d) => d.id),
  };
}

/** Confirm the drafts nobody asked about whose every criterion is already proved. */
export async function confirmProved(repo: string, db: DB): Promise<string[]> {
  const v = await importView(repo, db);
  for (const id of v.confirmable) setStatus(repo, db, id, "confirmed");
  return v.confirmable;
}

/** Run the tests behind every requirement's criteria, so the drafts show what's already proved. */
export async function runProvingTests(repo: string, db: DB): Promise<{ ran: number; note: string | null }> {
  const tests = testsFor(repo, db, loadReqs(repo).map((r) => r.id));
  if (!tests.length) return { ran: 0, note: "no test names a requirement yet: drafts cite tests as they're written" };
  return runTests(repo, db, tests);
}

export const hasCode = (repo: string) => existsSync(join(repo, ".git")) || existsSync(join(repo, "package.json")) || existsSync(join(repo, "pyproject.toml"));
