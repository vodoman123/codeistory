/** codeistory / cis command line. Loaded by cli.ts after warnings are filtered. */

import { resolve } from "node:path";
import { parseArgs } from "node:util";
import * as gitlog from "./gitlog.ts";
import { backtest, renderBacktest, saveReport } from "./backtest.ts";
import { buildCard, changeRange, renderCard, resolveRange } from "./card.ts";
import { e2eFlow, renderE2E, type FlowStart } from "./e2e.ts";
import { flowOf, renderFlow } from "./flow.ts";
import { build, refresh } from "./indexer.ts";
import { initParsers, SUPPORTED_LANGUAGES } from "./parse.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { connect, UserError } from "./store.ts";
import * as views from "./views.ts";

/** The part of the help about one command: `cis todo --help`. */
export function helpFor([cmd, sub]: string[]): string {
  const items = HELP.split("Commands:\n")[1].split("\n\n")[0].split(/\n(?=  \S)/).map((text) => ({ text, words: text.trim().split(/\s+/) }));
  const all = items.filter((x) => x.words[0] === cmd);
  const one = all.filter((x) => sub && x.words[1].split("|").includes(sub));
  const some = one.length ? one : all;
  return some.length ? `Usage: cis [-C <repo>] <command> [options]\n\n${some.map((x) => x.text).join("\n")}` : "";
}

const HELP = `cis — code is story: a per-function map of your codebase

Usage: cis [-C <repo>] <command> [options]

Commands:
  index [--coverage <report>]...   index the current code (only changed files are redone)
        [--history]                also build the change map: replay every commit on the default branch
        [--since <date>]           build the change map from this date only (implies --history)
        [--app <name>]             index one app and the packages it uses (large monorepos)
                                   Once a change map exists, plain \`index\` keeps it current cheaply.
  history <function>               every change to one function, oldest first
  flow <function> [--depth N]      how a function runs: its branches, loops, early exits and calls
  flow "<entry>" [--app A]         end to end from an entry point (see cis entries), 3 calls deep
  backtest [--since <when>] [--window <days>]
                                   do careful-lane changes need more fixes later? (needs --history)
  card [A..B | A...B] [--all]      what a change does: functions changed, gaps opened and closed
                                   (default: this branch and working tree vs the default branch)
  apps                             apps and packages (monorepos); scope views with --app <name>
  entries [--app A]                where execution starts: routes, screens, handlers, CLIs, jobs
  map [path] [--limit N] [--app A] files ranked worst first
  show <function|file> [--all]     everything known about one function
  status                           what the index holds
  tui                              the same, by keyboard in the terminal: map, files, functions, flows, card
  view [--app A] [--no-open]       the codebase as a picture: a map of each app and its flows (one local HTML file)
  link <function|entry|words> [--open]
                                   a link to the page's section on it: its flow, the step highlighted, and the
                                   screenshot beside it (the running cis serve, else the local file)
  reqs [app]                       requirements: flows covered by confirmed ones, criteria verified, drift
  reqs draft <app> [--record f]    flows no requirement names, for a model to draft from; --record checks and writes
  reqs import [--dry-run]          sync with the trackers you use (GitHub, Jira, Linear, GitLab, Azure Boards,
                                   Shortcut), found from the remote, ticket keys in commits and your credentials:
                                   tickets become requirements; criteria changed here are written back; one status
                                   comment per ticket, edited in place (--init writes codeistory.reqs.json to choose)
  reqs trackers                    which trackers were found, and what's needed to read and write them
  reqs push <id> [--to jira]       create a ticket for a requirement written here
  reqs link [--record f]           imported requirements to link to flows and lines, for a model; --record checks
  reqs verify [--junit report.xml|Run.xcresult|build/test-results/**/*.xml] test results for criteria; then what a model should judge (code, screens, API)
  reqs verify --base                      also run the main branch's version of the tests this branch changed
  reqs verdict --record f          check and store a model's verdicts: { "verdicts": [{ "req": "R-001", "criterion": "A1", "verdict":
                                   "pass" | "fail", "reason": "…", "citations": [{ "path", "start", "end", "quote" }] }] }
  reqs confirm|change|reject <id>  set a requirement's status (confirm records the code it was agreed against)
  reqs new "<title>" [--app A] [--flow F]  write a proposed requirement
  new [--no-open] [--port N]       start a project from requirements: describe it, answer a few questions, confirm
                                   reqs/ (the first commit, before any code), then build it requirement by requirement
  new --record <draft.json>        keep a draft made elsewhere (the /codeistory:new skill records it for you)
  next                             what to build next: the first requirement, in journey order, that isn't proved
  import [--no-open] [--port N]    bring an existing project in: index it, take screenshots if it's running
                                   (codeistory.shots.json), then open the page on the questions only you can answer
  questions [--app A] [--all]      import, step 2: what the code can't tell us, as questions only you can answer
                                   (endpoints missing their neighbours' guard, races, silent failures, untested
                                   criteria, flows nothing covers); each answer becomes a criterion or a fix
  questions answer <id> <choice> [--note "…"]
  todo                             the work your answers created: fixes, tests to add, flows to remove
  watch                            re-check on save: after each change, run the tests behind the criteria it
                                   touches and say what broke or came back (codeistory.tests.json names runners)
  serve [--port 4280] [--no-watch]              the app: an inbox of what needs you, a page per requirement with its proof,
                                   and the code map at /map
  launch [app] [--out dir]         a launch readiness review per app, drafted from the code: verdict, risks with
                                   evidence, journeys with screenshots, how it's run, open questions (md + html)
  shots --from <folder>            attach screenshots your UI tests saved (XCUITest, Android, Playwright…) to the
                                   screens they show; names are matched, never guessed (repeatable)
  shots [--init] [--only screens|api] [--app A]
                                   screenshots of every screen (Playwright) and responses of API routes (GET only
                                   unless configured), from a running app; addresses and login in codeistory.shots.json
  before-after [A..B] [--screen /x]... [--fresh]
                                   what a change does to the screens: runs the app as it was and as it is now, in
                                   copies, and makes a side-by-side picture of each screen that looks different
                                   ("compare" in codeistory.shots.json says how to run it)
  journeys [name]... [--read]      what people do from start to finish, clicked through twice in a copy with a picture of each
                                   step, for a person to say it's right ("journeys" in codeistory.shots.json). With none
                                   yet: what the project has to make them from. --read runs nothing
  change                           what this branch changes in words, screens and the API, who asked for each, what still
                                   needs a person's answer (given on the page: cis serve, then This change)
  change --explain "what was asked for"
                                   the same in a few plain sentences, written by your own Claude Code from what was found
  hunt [--app A] [--limit N]       where bugs are most likely: targets for /codeistory:hunt, with reasons
  docs [path]                      docs that may be stale: doc comments and Markdown older than their code
  docs --backtest                  were doc comments that later got fixed flagged before the fix?
  ai export | ai import [file]      share what models wrote (summaries, charts…) through codeistory-ai.jsonl:
                                   export what's valid now; import checks each one against this code
  alerts sync                      read alert rules, issues and incidents from Sentry, Datadog, Grafana,
                                   Prometheus, New Relic, PagerDuty and CloudWatch (tokens from the environment)
  alerts [--rules <path>]          alert rules kept as code (Prometheus, Grafana, Datadog, Sentry, New Relic,
                                   CloudWatch; --rules reads another repo) and the code that feeds each one
  readiness [app]                  production readiness per entry: failures that nothing logs or reports,
                                   expected (4xx) failures, success metrics, tested functions on the path
  search <words>                   find code by what it says and what it means: names, code words, error
                                   messages, docs, and what models wrote (summaries, chart boxes)
  edges [path]                     edge cases: state left set on some path; check-then-act races; endpoints and
                                   classes missing what most of their siblings have
  noticed <function|file> --test "<command>" [--limit N]
                                   would a test notice? turns each decision round, in a copy of the repo, and runs
                                   the tests: the ones that still pass aren't checking it
                                   (if they run a built app, build it in the command: "npm run build && npm test")
  siblings [class]                 classes of a kind side by side: which one handles what, and what each leaves out
  tickets sync                     link changes to their PRs, issues and tracker keys (GitHub via gh or GITHUB_TOKEN)
  why <function|commit>            why a function's changes happened (a reason trail), or why one commit did
  trend [path] [--every week|month] [--since <date>]
                                   open gaps over time per folder, from the change map
  mcp                              run as an MCP server (Claude Code plugin; see plugin/)
  action [--no-comment]            in GitHub Actions: the card on the PR (see action.yml)
  infer pending --kind summary|branch|feature|module [--app A] [--limit N]
                                   AI work to do, as JSON (the plugin's pending_inferences)
  infer record <file.json|->       store inferences [{kind,target,text,citations,model}], citations checked

Every command takes --json. -C picks the repository (default: current directory).
`;

function repoOf(arg: string | undefined): string {
  const dir = arg ?? process.cwd();
  try {
    return gitlog.repoRoot(dir);
  } catch {
    fail(`${dir} is not inside a git repository`);
  }
}

function fail(msg: string, code = 1): never {
  process.stderr.write(`cis: ${msg}\n`);
  process.exit(code);
}

const print = (s: string) => process.stdout.write(s + "\n");
const printJson = (v: unknown) => print(JSON.stringify(v, null, 2));

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      C: { type: "string", short: "C" },
      json: { type: "boolean", default: false },
      backtest: { type: "boolean", default: false },
      rules: { type: "string", multiple: true },
      coverage: { type: "string", multiple: true },
      limit: { type: "string" },
      all: { type: "boolean", default: false },
      since: { type: "string" },
      history: { type: "boolean", default: false },
      "no-open": { type: "boolean", default: false },
      open: { type: "boolean", default: false },
      from: { type: "string", multiple: true },
      "no-comment": { type: "boolean", default: false },
      "no-watch": { type: "boolean", default: false },
      window: { type: "string" },
      app: { type: "string" },
      kind: { type: "string" },
      every: { type: "string" },
      depth: { type: "string" },
      lanes: { type: "string" },
      init: { type: "boolean", default: false },
      out: { type: "string" },
      junit: { type: "string", multiple: true },
      record: { type: "string" },
      test: { type: "string" },
      screen: { type: "string", multiple: true },
      fresh: { type: "boolean" },
      model: { type: "string" },
      flow: { type: "string", multiple: true },
      port: { type: "string" },
      note: { type: "string" },
      to: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      base: { type: "boolean", default: false },
      read: { type: "boolean", default: false },
      explain: { type: "string" },
      only: { type: "string" },
      "allow-remote": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const [cmd, ...rest] = positionals;
  if (values.help || !cmd) {
    print(helpFor(positionals) || HELP);
    return cmd || values.help ? 0 : 2;
  }
  // a new project may start in an empty folder: it becomes a repo first (#67)
  if (cmd === "new") (await import("./newproject.ts")).initRepo(resolve(values.C ?? process.cwd()));
  const repo = repoOf(values.C);
  const limit = values.limit !== undefined ? Number(values.limit) : undefined;

  switch (cmd) {
    case "index": {
      const say = values.json ? undefined : (m: string) => process.stderr.write(`  ${m}\n`);
      if (say) process.stderr.write(`Indexing ${repo}\n`);
      const stats = await build(repo, {
        reports: values.coverage?.map((p) => resolve(p)),
        progress: say,
        history: values.history,
        since: values.since,
        app: values.app,
      });
      if (values.json) printJson(stats);
      else {
        print(
          `Indexed ${stats.functions} functions in ${stats.files} files (${stats.testFiles} test files) in ${stats.seconds}s. ` +
            `Coverage: ${stats.coverageReports.join(", ") || "none"}.`,
        );
        if (stats.skipped.length) {
          const n = stats.skipped.reduce((a, [, c]) => a + c, 0);
          const what = stats.skipped.slice(0, 4).map(([ext, c]) => `${c} ${ext}`).join(", ") + (stats.skipped.length > 4 ? ", …" : "");
          print(`Skipped ${n} file${n === 1 ? "" : "s"} codeistory can't read yet (${what}): it reads ${SUPPORTED_LANGUAGES}.`);
          if (n > stats.files) print("Most of this repo's code isn't in the index, so the map, cards and flows leave it out.");
        }
        if (stats.unread.length) {
          const n = stats.unread.reduce((a, [, c]) => a + c, 0);
          print(`Couldn't read ${n} line${n === 1 ? "" : "s"} in ${stats.unread.length} file${stats.unread.length === 1 ? "" : "s"}, so what's there isn't in the index: ${stats.unread.slice(0, 3).map(([p, c]) => `${p} (${c})`).join(", ")}${stats.unread.length > 3 ? ", …" : ""}.`);
        }
        const h = stats.history;
        if (!h) print("Change map: not built. `cis index --history` replays every commit (add --since <date> on big repos).");
        else if (!h.commits) print("Change map: up to date.");
        else
          print(
            `Change map: ${h.resumed ? "added" : "replayed"} ${h.commits} commits, ${h.events} function events, ` +
              `${h.parsed} file versions parsed, in ${h.seconds}s.`,
          );
        print("Next: `cis map` for the worst files, `cis show <function>` for one function.");
      }
      return 0;
    }
    case "map": {
      const db = connect(repo);
      const rows = views.fileRows(db, rest[0] ?? "", values.app);
      if (values.json) printJson(limit ? rows.slice(0, limit) : rows);
      else {
        print(views.renderMap(rows, limit ?? 20));
        const up = views.risingFolders(db, rest[0] ?? "");
        if (up.length) print(`Rising open gaps (8 weeks): ${up.slice(0, 5).map((f) => `${f.folder}/ ${f.gaps[0]}→${f.gaps.at(-1)}`).join(", ")}${up.length > 5 ? ", …" : ""}`);
        else if (!rows.some((r) => r.trend)) print("Trends: run `cis index --history` (or --since <date>) to see how each file is changing.");
      }
      return 0;
    }
    case "show": {
      const query = rest[0];
      if (!query) fail("show needs a function name, id or file path", 2);
      const db = connect(repo);
      const matches = views.findFunctions(db, query);
      if (!matches.length) fail(`no function matches '${query}'`);
      const all = values.all || matches.every((m) => m.path === query); // a file path asks for all its functions
      if (matches.length > 1 && !all) {
        if (values.json) printJson(matches.map((m) => m.id));
        else {
          print(`${matches.length} functions match '${query}'; pick one by id or pass --all:`);
          for (const m of matches.slice(0, 25)) print(`  ${m.id}`);
        }
        return 2;
      }
      const details = matches.map((m) => views.functionDetail(db, m));
      if (values.json) printJson(all ? details : details[0]);
      else print(details.map(views.renderFunction).join("\n\n"));
      return 0;
    }
    case "backtest": {
      const say = values.json ? undefined : (m: string) => process.stderr.write(`  ${m}\n`);
      const report = await backtest(repo, {
        lanes: values.lanes !== undefined ? Number(values.lanes) : undefined,
        since: values.since,
        windowDays: values.window ? Number(values.window) : undefined,
        progress: say,
      });
      const path = saveReport(repo, report);
      if (values.json) printJson(report);
      else print(renderBacktest(report) + `\nEvery change and its label: ${path}`);
      return 0;
    }
    case "card": {
      const card = await buildCard(repo, resolveRange(repo, rest[0]), { lanes: values.lanes !== undefined ? Number(values.lanes) : undefined });
      if (values.json) printJson(card);
      else print(renderCard(card, values.all));
      return 0;
    }
    case "flow": {
      const query = rest[0];
      if (!query) fail("flow needs a function name, id or path:name", 2);
      const db = connect(repo);
      const depth = values.depth !== undefined ? Number(values.depth) : undefined;
      // An entry point by its label ("GET /users", "screen /cart"): end to end.
      const entries = views.matchEntries(views.entryRows(db, values.app), query);
      if (entries.length > 1 && new Set(entries.map((e) => e.label)).size > 1 && !values.all) {
        // one name, several screens (a SwiftUI and a Compose "Room"): say which, don't pick
        print(`'${query}' is ${entries.length} screens; pick one:`);
        for (const e of entries) print(`  cis flow "${e.label}"   ${e.path}:${e.line}`);
        return 2;
      }
      if (entries.length) {
        if (new Set(entries.map((e) => e.app)).size > 1 && !values.app) {
          print(`'${query}' is an entry point in ${new Set(entries.map((e) => e.app)).size} apps; pick one with --app:`);
          for (const e of entries.slice(0, 25)) print(`  --app ${e.app}   ${e.path}:${e.line}`);
          return 2;
        }
        const flows = [];
        for (const e of entries.slice(0, values.all ? entries.length : 1)) {
          const f = await e2eFlow(repo, db, e as FlowStart, depth ?? 3, limit ?? 40);
          if (f) flows.push(f);
        }
        if (values.json) printJson(flows.length === 1 ? flows[0] : flows);
        else print(flows.map(renderE2E).join("\n\n") || "That entry has no function to follow (its handler isn't in this repo).");
        if (entries.length > 1 && !values.all && !values.json) print(`(${entries.length} entries match in this app; --all shows each)`);
        return 0;
      }
      const matches = views.findFunctions(db, query);
      if (!matches.length) fail(`no function matches '${query}'`);
      if (matches.length > 1 && !values.all) {
        print(`${matches.length} functions match '${query}'; pick one by id or pass --all:`);
        for (const m of matches.slice(0, 25)) print(`  ${m.id}`);
        return 2;
      }
      if (depth) {
        // a function, followed through its calls
        const m = matches[0];
        const app = views.appRows(db).find((a) => views.pathInApp(views.appRows(db), a, m.path))?.name ?? "";
        const f = await e2eFlow(repo, db, { app, kind: "function", label: `${m.name}()`, path: m.path, line: m.start, targetId: m.id, span: null, module: false }, depth, limit ?? 40);
        if (values.json) printJson(f);
        else print(f ? renderE2E(f) : "No control flow found.");
        return 0;
      }
      // One function, with the health overlay (#33): the same path as end-to-end flows, at depth 0.
      const appsList = views.appRows(db);
      const out = [];
      for (const m of matches) {
        const app = appsList.find((a) => views.pathInApp(appsList, a, m.path))?.name ?? "";
        const f = await e2eFlow(repo, db, { app, kind: "function", label: `${m.name}()`, path: m.path, line: m.start, targetId: m.id, span: null, module: false }, 0, limit ?? 40);
        if (f) out.push(f);
      }
      if (values.json) printJson(out.length === 1 ? out[0] : out);
      else print(out.map(renderE2E).join("\n\n") || "No control flow found (is the index current? run `cis index`).");
      return 0;
    }
    case "entries": {
      const rows = views.entryRows(connect(repo), values.app);
      if (values.json) printJson(rows);
      else print(views.renderEntries(rows, limit ?? 40));
      return 0;
    }
    case "infer": {
      const { pending, record } = await import("./infer.ts");
      const { actionsOf, decisionsOf } = await import("./flow.ts");
      const db = connect(repo);
      if (rest[0] === "pending" && values.kind === "ticket") {
        const { ticketCheckWork } = await import("./tickets.ts");
        printJson(await ticketCheckWork(repo, db));
        return 0;
      }
      if (rest[0] === "pending") {
        await initParsers();
        const kind = (values.kind ?? "summary") as "summary" | "branch" | "step" | "chart" | "journey" | "feature" | "module" | "why" | "doc";
        const decisions = (fid: string, kind?: string) => {
          const r = db.prepare("SELECT path, name, start, end FROM functions WHERE id = ?").get(fid) as any;
          const f = r ? flowOf(r.path, readFileSync(join(repo, r.path), "utf8"), r.name, r.start, r.end) : null;
          return f ? (kind === "step" ? actionsOf(f.steps) : decisionsOf(f.steps)) : [];
        };
        printJson(pending(db, repo, kind, { app: values.app, limit, decisions }));
        return 0;
      }
      if (rest[0] === "record") {
        await initParsers(); // a chart is checked against the flow, which needs the parsers
        const src = !rest[1] || rest[1] === "-" ? readFileSync(0, "utf8") : readFileSync(resolve(rest[1]), "utf8");
        const items = [JSON.parse(src)].flat();
        let stored = 0;
        for (const it of items) {
          const r = record(db, repo, it);
          if (r.ok) stored++;
          else process.stderr.write(`rejected ${it.kind} ${it.target}:\n  - ${r.errors.join("\n  - ")}\n`);
        }
        print(`stored ${stored} of ${items.length}`);
        return stored === items.length ? 0 : 1;
      }
      fail("usage: cis infer pending --kind summary|branch [--app A] | cis infer record <file.json|->", 2);
    }
    case "why": {
      const { whyOf, whyLine } = await import("./why.ts");
      const q = rest[0];
      if (!q) fail("why needs a function or a commit", 2);
      const db = connect(repo);
      const sha = /^[0-9a-f]{7,40}$/.test(q) ? gitlog.revParse(repo, q) : null;
      if (sha) {
        const w = whyOf(repo, db, sha);
        if (values.json) printJson(w);
        else print(`${sha.slice(0, 7)}  ${whyLine(w)}`);
        return 0;
      }
      const m = views.findFunctions(db, q);
      if (m.length !== 1) fail(m.length ? `${m.length} functions match '${q}'; use an id` : `no function or commit matches '${q}'`);
      const ev = views.historyEvents(db, m[0].id);
      if (!ev) fail("no change map yet: run `cis index --history`");
      const trail = ev.filter((e) => !e.changes.includes("baseline")).map((e) => ({ date: e.date, sha: e.sha, changes: e.changes, why: whyOf(repo, db, e.sha40) }));
      if (values.json) printJson({ id: m[0].id, trail });
      else {
        print(`${m[0].id}: why it changed`);
        for (const t of trail) print(`  ${t.date}  ${t.sha.slice(0, 7)}  ${t.changes.join(", ").padEnd(16)}  ${whyLine(t.why)}`);
      }
      return 0;
    }
    case "tickets": {
      const { syncTickets } = await import("./tickets.ts");
      if (rest[0] !== "sync") fail("usage: cis tickets sync", 2);
      const say = values.json ? undefined : (m: string) => process.stderr.write(`  ${m}\n`);
      const s = await syncTickets(repo, connect(repo), { say });
      if (values.json) printJson(s);
      else {
        print(`${s.withRef} of ${s.commits} changes reference a PR, issue or ticket (${Math.round((100 * s.withRef) / s.commits)}%).`);
        if (s.source === "github") print(`Fetched ${s.prsFetched} pull requests and ${s.issues} issues they close; ${s.fixesFromLabels} changes newly marked as fixes from bug labels.`);
        else print("No GitHub remote: references are kept from git only.");
      }
      return 0;
    }
    case "trend": {
      const { trend, renderTrend } = await import("./trend.ts");
      const t = trend(connect(repo), { every: values.every === "month" ? "month" : "week", since: values.since, prefix: rest[0] });
      if (values.json) printJson(t);
      else print(renderTrend(t, { prefix: rest[0], limit: limit ?? 25 }));
      return 0;
    }
    case "ai": {
      const { exportAI, importAI, SHARED_FILE } = await import("./share.ts");
      await initParsers();
      const db = connect(repo);
      const file = rest[1] ? resolve(rest[1]) : join(repo, SHARED_FILE);
      if (rest[0] === "export") {
        const r = exportAI(repo, db, file);
        print(`Wrote ${r.written} result${r.written === 1 ? "" : "s"} to ${r.file}${r.skipped ? ` (${r.skipped} left out: made for code that has changed)` : ""}. Commit it to share them.`);
      } else if (rest[0] === "import") {
        const r = importAI(repo, db, file);
        if (!r) throw new UserError(`no ${file} to import`);
        print(`Imported ${r.imported}; ${r.known} already here; ${r.stale} for code that has changed${r.rejected ? `; ${r.rejected} rejected by the checks` : ""}.`);
      } else throw new UserError("cis ai export | cis ai import [file]");
      return 0;
    }
    case "reqs": {
      if (rest[0] === "trackers") {
        // needs no index: the remote, git history and the environment
        const T = await import("./trackers.ts");
        const cfg = T.loadSources(repo);
        print(cfg?.sources?.length ? `From ${T.SOURCES_FILE}: ${cfg.sources.map((x) => x.type).join(", ")}` : T.renderFound(T.detectSources(repo)));
        return 0;
      }
      const R = await import("./reqs.ts");
      const { readFileSync } = await import("node:fs");
      await initParsers();
      const db = connect(repo);
      const sub = rest[0];
      const readJson = (p: string) => JSON.parse(readFileSync(resolve(p), "utf8"));
      if (sub === "draft") {
        const app = rest[1] ?? values.app;
        if (!app) throw new UserError("cis reqs draft <app>");
        if (values.record) {
          const r = R.recordDrafts(repo, db, app, readJson(values.record), values.model);
          if (r.errors.length) throw new UserError(`not written:\n  ${r.errors.join("\n  ")}`);
          print(`Wrote ${r.written.length} requirement${r.written.length === 1 ? "" : "s"} (status inferred):\n  ${r.written.join("\n  ")}`);
        } else printJson(R.draftWork(repo, db, app, limit ?? 12));
        return 0;
      }
      if (sub === "import") {
        const T = await import("./trackers.ts");
        if (values.init) {
          const { existsSync, writeFileSync } = await import("node:fs");
          const { join } = await import("node:path");
          const p = join(repo, T.SOURCES_FILE);
          if (existsSync(p)) throw new UserError(`${T.SOURCES_FILE} already exists`);
          writeFileSync(p, JSON.stringify(T.starterSources(repo), null, 2) + "\n");
          print(`Wrote ${p}: edit the sources (GitHub, Jira, Linear, GitLab, Azure Boards, Shortcut), then cis reqs import.`);
          return 0;
        }
        const res = await T.syncRequirements(repo, db, { dryRun: values["dry-run"] });
        print(T.renderSync(res, values["dry-run"]));
        const work = R.linkWork(repo, db);
        if (work.items.length) print(`\n${work.items.length + work.remaining} imported requirement(s) still need flows or citations: /codeistory:reqs in Claude Code links them (or cis reqs link --json / --record).`);
        return res.every((r) => r.ok) ? 0 : 1;
      }
      if (sub === "push") {
        if (!rest[1]) throw new UserError("cis reqs push <id> [--to github|gitlab|jira|linear|azure]");
        const T = await import("./trackers.ts");
        const r = await T.pushRequirement(repo, rest[1], { to: values.to });
        print(`${r.id} is now ${r.source}: ${r.url}`);
        return 0;
      }
      if (sub === "link") {
        if (values.record) {
          const r = R.recordLinks(repo, db, readJson(values.record));
          if (r.errors.length) throw new UserError(`not linked:\n  ${r.errors.join("\n  ")}`);
          print(`Linked ${r.updated.join(", ")}.`);
        } else printJson(R.linkWork(repo, db, { limit: limit ?? 10 }));
        return 0;
      }
      if (sub === "verify") {
        await refresh(repo, db, (m) => process.stderr.write(`${m}\n`));
        if (values.junit?.length) {
          const res = R.readJunit(repo, values.junit.map((p) => resolve(p)), db);
          if (!values.json) print(`Read ${res.length} test results (${res.filter((x) => x.status === "fail").length} failed).`);
        }
        if (values.base) {
          // tests this branch edited while their criteria stayed the same: the main branch's version has to pass too
          const B = await import("./basetests.ts");
          const base = B.baseOf(repo);
          const b = await B.runBaseTests(repo, db, base, R.loadReqs(repo), (await import("./agreed.ts")).loadAgreed(repo), { setup: true });
          if (!values.json && !b.ran && b.note) print(`${base.ref}'s version of the tests this branch changes couldn't be run: ${b.note}. What earlier runs said is kept.`);
          else if (!values.json) print(b.ran || b.note ? `Ran ${base.ref}'s version of ${b.ran} test${b.ran === 1 ? "" : "s"} this branch changes: ${[`${b.passed} passed`, ...(b.failed.length ? [`failed for ${b.failed.join(", ")}`] : []), ...(b.unstarted.length ? [`couldn't start for ${b.unstarted.join(", ")}`] : [])].join("; ")}${b.note ? ` (${b.note})` : ""}.` : `None of the tests behind criteria this branch leaves as they were was edited.`);
          if (!values.json && b.setup?.ran) print(B.setupLine(b.setup, base.ref));
        }
        const work = R.verdictWork(repo, db, { app: values.app, limit: limit ?? 20 });
        if (values.json) printJson(work);
        else print(`${R.renderCoverage(R.coverage(repo, db, { app: values.app }))}\n\n${work.items.length ? `${work.items.length} criteria for a model to judge (code, screens, API responses): /codeistory:reqs in Claude Code, or cis reqs verify --json` : "Nothing waiting for a model's verdict."}`);
        return 0;
      }
      if (sub === "verdict") {
        if (!values.record) throw new UserError("cis reqs verdict --record <verdicts.json>");
        const r = R.recordVerdicts(repo, db, readJson(values.record), values.model);
        if (r.errors.length) print(`Not stored:\n  ${r.errors.join("\n  ")}`);
        print(`Stored ${r.recorded} verdict${r.recorded === 1 ? "" : "s"}.`);
        return r.errors.length ? 1 : 0;
      }
      if (sub === "confirm" || sub === "change" || sub === "reject") {
        if (!rest[1]) throw new UserError(`cis reqs ${sub} <id>`);
        const agent = sub === "confirm" ? (await import("./agreed.ts")).runningAgent() : null;
        if (agent) throw new UserError(`Agreeing to a requirement is a person's to do, and this is running under ${agent}. Ask them to accept ${rest[1]} in \`cis serve\`, or to run this in their own terminal.`);
        const r = R.setStatus(repo, db, rest[1], sub === "confirm" ? "confirmed" : sub === "change" ? "changed" : "rejected");
        if (sub === "change") print(`${r.id} is marked as changing. Its words are as they were: propose others by editing its criteria in the file.`);
        print(`${r.id} is ${r.status}${r.confirmed && sub === "confirm" ? ` (against the code as it is: ${r.confirmed.hash})` : ""}: ${r.path}`);
        return 0;
      }
      if (sub === "new") {
        if (!rest[1]) throw new UserError('cis reqs new "<title>" [--app A] [--flow "GET /x"]');
        const r = R.newReq(repo, { title: rest[1], app: values.app ?? null, flows: values.flow ?? [] });
        print(`Wrote ${r.path} (${r.id}, proposed). Add its acceptance criteria, then build it: /codeistory:build ${r.id}`);
        return 0;
      }
      const id = sub && /^r-?\d+$/i.test(sub) ? `R-${sub.replace(/\D/g, "")}` : null;
      const cov = R.coverage(repo, db, { app: id ? undefined : (sub ?? values.app) });
      if (id) {
        const r = cov.reqs.find((x) => x.id === id);
        if (!r) throw new UserError(`no requirement ${id}`);
        if (values.json) printJson(r);
        else print(R.renderOne(r));
        return 0;
      }
      if (sub && !cov.reqs.length && !cov.flows.length) throw new UserError(`no app called ${sub} here. \`cis reqs\` lists them all, \`cis reqs R-001\` shows one`);
      if (values.json) printJson(cov);
      else print(R.renderCoverage(cov));
      return 0;
    }
    case "new": {
      const N = await import("./newproject.ts");
      if (values.record) {
        const { readFileSync } = await import("node:fs");
        const r = N.recordDraft(repo, JSON.parse(readFileSync(resolve(values.record), "utf8")), values.model);
        if (r.errors.length) throw new UserError(`not kept:\n  ${r.errors.join("\n  ")}`);
        print("Draft kept: answer its questions and confirm it in the page (cis new).");
        return 0;
      }
      process.stderr.write(`Reading ${repo}\n`);
      await build(repo, {});
      const p = N.loadNew(repo);
      print(p?.confirmed ? "Requirements already confirmed: the page opens on the build track." : p?.draft ? "A draft is waiting: answer its questions and confirm it." : p ? "Description saved: /codeistory:new in Claude Code drafts the requirements." : "Describe what people should be able to do; nothing is written to the repo until you confirm.");
      const { serve } = await import("./serve.ts");
      await serve(repo, Number(values.port ?? 4280), undefined, values["no-open"] ? {} : { open: p?.confirmed ? "build" : "new" });
      return 0;
    }
    case "next": {
      const { appData } = await import("./app.ts");
      await build(repo, {}); // the code as it is now; and in a new project nothing has read it yet
      const db = connect(repo);
      const d = await appData(repo, db);
      if (!d.track) throw new UserError("no build track: projects started with cis new have one (reqs/journeys.json)");
      const n = d.track.next;
      const r = n ? d.reqs.find((x) => x.id === n.id) : null;
      const waits = d.reqs.filter((x) => x.state === "needs").length;
      if (values.json) printJson({ next: n, req: r ?? null, sentBack: d.track.sentBack, unseen: d.track.unseen });
      else if (d.track.sentBack.length) print([`Sent back, to put right first:`, ...d.track.sentBack.map((t) => `  ${t.text}`), ...(r ? ["", `Then ${r.id} ${r.title}: ${r.why}. Build it: /codeistory:build ${r.id}`] : [])].join("\n"));
      else print(n && r ? `${r.id} ${r.title} (${n.journey}): ${r.why}. Build it: /codeistory:build ${r.id}` : `Every requirement is proved.${waits ? ` ${waits === 1 ? "One waits" : `${waits} wait`} for a person to accept the change: cis serve, then This change.` : " Next: cis launch."}`);
      if (!values.json && n && (await import("./newproject.ts")).loadBrief(repo)) print("What it was agreed with, and what's ruled out: reqs/brief.md");
      const waiting = [d.change?.open ? `${d.change.open} on This change` : "", d.journeys?.open ? `${d.journeys.open} under Journeys` : "", ((k) => (k ? `${k} question${k === 1 ? "" : "s"} left open` : ""))(d.reqs.reduce((k, x) => k + x.leftOpen.length, 0))].filter(Boolean);
      if (!values.json && waiting.length) print(`Waiting for a person: ${waiting.join(", ")} (cis serve).`);
      if (!values.json) for (const u of d.track.unseen) print(`${u.id} ${u.title} is built, and no journey shows it: add its steps to “${u.journey}” in codeistory.shots.json, with "for": "${u.id}".`);
      return 0;
    }
    case "import": {
      // an existing project: map it, then clarify what the code can't settle (#64)
      const say = (m: string) => process.stderr.write(`  ${m}\n`);
      process.stderr.write(`Reading ${repo}\n`);
      const stats = await build(repo, { progress: say });
      const db = connect(repo);
      const apps = views.appRows(db);
      const R = await import("./reqs.ts");
      const flows = R.flowsOfRepo(db);
      let reqs = R.loadReqs(repo);
      const { existsSync } = await import("node:fs");
      const { join } = await import("node:path");
      const S = await import("./shots.ts");
      let shots = "";
      if (existsSync(join(repo, S.CONFIG_FILE))) {
        try {
          const r = await S.takeShots(repo, db, {});
          shots = `${r.shots.length} screens and responses captured`;
        } catch (e) {
          shots = `screenshots skipped: ${(e as Error).message.split("\n")[0]}`;
        }
      }
      // the trackers the team uses: tickets become requirements before questions are asked about them
      const T = await import("./trackers.ts");
      const cfg = T.sourcesOf(repo);
      if (cfg.sources.length) {
        try {
          print(T.renderSync(await T.syncRequirements(repo, db)));
        } catch (e) {
          print(`Trackers: ${(e as Error).message}`);
        }
      }
      for (const d of cfg.found.filter((x) => !x.ready)) print(`Found ${d.source.type} (${d.why}); to read and write it, set ${d.need}.`);
      reqs = R.loadReqs(repo);
      const Q = await import("./questions.ts");
      const qs = Q.questions(repo, db);
      const cov = reqs.length ? R.coverage(repo, db) : null;
      const { appLines, testRunners, runnerText } = await import("./stack.ts");
      const screensOf = (n: string) => (db.prepare("SELECT COUNT(*) AS n FROM entries WHERE app = ? AND kind = 'screen'").get(n) as { n: number }).n;
      const lines = appLines((apps as any[]).map((a) => ({ name: a.name, dir: a.dir ?? "", files: a.files ?? 0, functions: a.functions ?? 0 })), screensOf);
      const runners = testRunners(repo, (apps as any[]).map((a) => a.dir ?? ""));
      print(`Found ${lines.length} app${lines.length === 1 ? "" : "s"} (${lines.slice(0, 4).map((l) => l.label).join(", ")}${lines.length > 4 ? ", …" : ""}), ${flows.length} flows, ${stats.functions} functions (${stats.testFiles} test files${runners.length ? `, run with ${runnerText(runners)}` : ""}).`);
      print(reqs.length ? `Requirements: ${reqs.length}, covering ${cov!.flows.filter((f) => f.reqs.length).length} of ${flows.length} flows.` : "No requirements yet: /codeistory:reqs in Claude Code drafts them from the code.");
      if (shots) print(shots[0].toUpperCase() + shots.slice(1).replace(/\.+$/, "") + ".");
      print(qs.length ? `${qs.length} question${qs.length === 1 ? "" : "s"} only you can answer: ${[...new Set(qs.map((q) => q.kind))].join(", ")}.` : "No open questions.");
      db.close();
      const { serve } = await import("./serve.ts");
      await serve(repo, Number(values.port ?? 4280), values.app, values["no-open"] ? {} : { open: "import" });
      return 0;
    }
    case "questions":
    case "todo": {
      const Q = await import("./questions.ts");
      await initParsers();
      const db = connect(repo);
      if (cmd === "todo" && rest[0] === "push") {
        if (!rest[1]) throw new UserError("cis todo push <id> [--to github|gitlab|jira|linear|azure]");
        const w = await (await import("./trackers.ts")).pushTodo(repo, db, rest[1], { to: values.to });
        print(`${w.item} is now ${w.source} ${w.key}: ${w.url}`);
        return 0;
      }
      if (cmd === "todo") {
        const t = Q.todos(repo, db);
        if (values.json) printJson(t);
        else print(Q.renderTodos(t));
        return 0;
      }
      if (rest[0] === "answer") {
        if (!rest[1] || !rest[2]) throw new UserError('cis questions answer <id> <choice> [--note "…"]');
        const d = Q.answer(repo, db, rest[1], rest[2], values.note);
        print(`${d.choice}${d.criterion ? ` → ${d.criterion}` : ""}. Recorded in ${Q.DECISIONS}.`);
        return 0;
      }
      const qs = Q.questions(repo, db, { app: values.app, all: values.all });
      if (values.json) printJson(qs);
      else print(Q.renderQuestions(qs, limit ?? 20, Q.uncheckedCode(db)));
      return 0;
    }
    case "watch": {
      const W = await import("./watch.ts");
      await initParsers();
      process.stderr.write(`Watching ${repo}: each save re-checks the criteria it touches (Ctrl-C to stop)\n`);
      W.watchRepo(repo, (r) => print(W.renderRecheck(r)));
      await new Promise(() => {});
      return 0;
    }
    case "serve": {
      const { serve } = await import("./serve.ts");
      await initParsers();
      await serve(repo, Number(values.port ?? 4280), values.app, { watch: !values["no-watch"] });
      return 0;
    }
    case "launch": {
      const { buildLaunch, launchApps, writeLaunch } = await import("./launch.ts");
      const { join } = await import("node:path");
      await initParsers();
      const db = connect(repo);
      const apps = rest[0] ?? values.app ? [views.findApp(db, (rest[0] ?? values.app)!).app.name] : launchApps(db);
      if (!apps.length) throw new UserError("No app has entry points (routes, pages, commands, jobs) to review.");
      const out = values.out ? resolve(values.out) : join(repo, ".codeistory", "launch");
      const reviews = [];
      for (const a of apps) {
        const r = buildLaunch(repo, db, a);
        if (!r.entries.length) continue;
        const paths = writeLaunch(repo, r, out);
        reviews.push({ ...r, files: paths });
        if (!values.json) print(`${r.app.padEnd(28)} ${r.verdict.padEnd(17)} ${String(r.risks.filter((x) => x.severity === "high").length).padStart(3)} high ${String(r.risks.filter((x) => x.severity === "medium").length).padStart(3)} medium   ${paths.html}`);
      }
      if (values.json) printJson(reviews);
      return 0;
    }
    case "shots": {
      const { CONFIG_FILE, loadConfig, renderShots, starterConfig, takeShots } = await import("./shots.ts");
      const db = connect(repo);
      if (values.init) {
        const { existsSync, writeFileSync } = await import("node:fs");
        const { join } = await import("node:path");
        const p = join(repo, CONFIG_FILE);
        if (existsSync(p)) throw new UserError(`${CONFIG_FILE} already exists`);
        writeFileSync(p, JSON.stringify(starterConfig(repo, db), null, 2) + "\n");
        print(`Wrote ${p}. Set each app's local address (guessed), and "login" if screens need a session. Then run \`cis shots\` with the app running.`);
        return 0;
      }
      if (values.from?.length) {
        // screenshots the UI tests already saved: attached to the screens they show
        const { importShots, renderImport } = await import("./testshots.ts");
        const r = importShots(repo, db, values.from.map((f) => resolve(f)));
        if (values.json) printJson(r);
        else print(renderImport(r));
        return 0;
      }
      if (!loadConfig(repo)) throw new UserError(`No ${CONFIG_FILE}: run \`cis shots --init\` first, or \`cis shots --from <folder>\` to use screenshots your UI tests saved.`);
      const only = values.only === "screens" || values.only === "api" ? values.only : undefined;
      const r = await takeShots(repo, db, { only, app: values.app, allowRemote: values["allow-remote"], progress: values.json ? undefined : (m) => process.stderr.write(`${m}\n`) });
      if (values.json) printJson(r.shots);
      else print(renderShots(r.shots, r.spec));
      return 0;
    }
    case "alerts": {
      const { findRules, emittedNames, matchAlerts, renderAlerts } = await import("./alerts.ts");
      const { syncMonitors, saveMonitors, loadMonitors } = await import("./monitors.ts");
      const db = connect(repo);
      if (rest[0] === "sync") {
        const files = (db.prepare("SELECT path FROM files").all() as { path: string }[]).map((r) => r.path);
        const m = await syncMonitors(process.env, files);
        if (!m.tools.length) throw new UserError("no monitoring tool configured: set SENTRY_AUTH_TOKEN + SENTRY_ORG, DD_API_KEY + DD_APP_KEY, GRAFANA_URL + GRAFANA_TOKEN, PROMETHEUS_URL, NEW_RELIC_API_KEY + NEW_RELIC_ACCOUNT_ID, PAGERDUTY_TOKEN, or AWS credentials (see cis help)");
        saveMonitors(db, m);
        for (const t of m.tools) print(`  ${t.ok ? "✓" : "✗"} ${t.tool.padEnd(11)} ${t.note}`);
        print(`Stored ${m.rules.length} alert rules, ${m.issues.length} issues, ${m.incidents.length} incidents. cis alerts / cis readiness use them.`);
        return 0;
      }
      const synced = loadMonitors(db);
      const rules = [...findRules(repo, (values.rules ?? []).map((p) => resolve(p))), ...(synced?.rules ?? [])];
      const paths = (db.prepare("SELECT path FROM files WHERE is_test = 0").all() as { path: string }[]).map((r) => r.path);
      const m = matchAlerts(rules, emittedNames(repo, paths));
      if (values.json) printJson({ ...m, issues: synced?.issues ?? [], incidents: synced?.incidents ?? [] });
      else {
        print(renderAlerts(m, { errorsWatched: rules.some((r) => r.errors) }));
        if (synced) {
          const firing = synced.issues.filter((i) => i.at).sort((a, b) => b.count - a.count);
          if (firing.length) {
            print(`\nErrors firing in the last 14 days, at code in this repo (Sentry, synced ${synced.synced.slice(0, 10)}):`);
            for (const i of firing.slice(0, 10)) print(`  ${String(i.count).padStart(7)}×  ${i.at}  ${i.title.slice(0, 70)}`);
          }
          if (synced.incidents.length) print(`\n${synced.incidents.length} PagerDuty incidents in 30 days; most recent: ${synced.incidents[0].title.slice(0, 80)}`);
        }
      }
      return 0;
    }
    case "readiness": {
      const { globalHandlers, readinessOf, renderReadiness } = await import("./readiness.ts");
      const { current } = await import("./infer.ts");
      await initParsers();
      const db = connect(repo);
      const handlers = globalHandlers(repo, db);
      const rows = views.entryRows(db, rest[0] ?? values.app) as any[];
      // the app's critical path first, then routes and procedures, then the rest
      const onPath = new Set<string>();
      for (const a of new Set(rows.map((r) => r.app))) {
        const j = current(db, "journey", `app:${a}`, repo);
        for (const s of j ? JSON.parse(j.text).steps : []) onPath.add(`${a}\t${s.entry}`);
      }
      const rank = (r: any) => (onPath.has(`${r.app}\t${r.label}`) ? 0 : r.kind === "route" || r.kind === "procedure" ? 1 : r.kind === "api" ? 3 : 2);
      rows.sort((a, b) => rank(a) - rank(b));
      const rs = rows.map((e) => readinessOf(repo, db, e, handlers)).filter((r): r is NonNullable<typeof r> => !!r);
      const { findRules, emittedNames, matchAlerts } = await import("./alerts.ts");
      const { loadMonitors } = await import("./monitors.ts");
      const rules = [...findRules(repo, (values.rules ?? []).map((p) => resolve(p))), ...(loadMonitors(db)?.rules ?? [])];
      const am = matchAlerts(rules, emittedNames(repo, (db.prepare("SELECT path FROM files WHERE is_test = 0").all() as { path: string }[]).map((r) => r.path)));
      const alerts = { rules: rules.length, errorsWatched: rules.some((r) => r.errors), watchedMetrics: new Set(am.rules.flatMap((x) => x.feeds.filter((f) => f.kind !== "log").map((f) => f.name))).size, unwatchedMetrics: am.unwatched.length };
      if (values.json) printJson({ handlers, alerts, entries: rs });
      else print(renderReadiness(rs, handlers, limit ?? 25, alerts));
      return 0;
    }
    case "search": {
      const q = rest.join(" ").trim();
      if (!q) throw new UserError("search for something: cis search <words>");
      const { searchFresh, renderHits } = await import("./search.ts");
      const hits = searchFresh(repo, connect(repo), q, limit ?? 20);
      if (values.json) printJson(hits);
      else print(renderHits(hits, q));
      return 0;
    }
    case "edges": {
      const { leaks, renderLeaks } = await import("./edges.ts");
      await initParsers();
      const { races, renderRaces } = await import("./edges.ts");
      const { missingGuards, renderMissingGuards } = await import("./guards.ts");
      const { missingHooks, renderMissingHooks } = await import("./siblings.ts");
      const db = connect(repo);
      const ls = leaks(repo, db, rest[0] ?? "");
      const rs = races(repo, db, rest[0] ?? "");
      const gs = missingGuards(repo, db, { app: values.app });
      const hs = missingHooks(db, rest[0] ?? "");
      if (values.json) printJson({ leaks: ls, races: rs, guards: gs, siblings: hs });
      else print(`${renderLeaks(ls, limit ?? 30)}\n\n${renderRaces(rs, limit ?? 30)}\n\n${renderMissingGuards(gs, limit ?? 30)}\n\n${renderMissingHooks(hs, limit ?? 30)}`);
      return 0;
    }
    case "before-after": {
      const { beforeAfter, renderBeforeAfter } = await import("./beforeafter.ts");
      const r = await beforeAfter(repo, changeRange(repo, rest[0]), { screens: values.screen, app: values.app, allowRemote: values["allow-remote"], fresh: values.fresh, say: (s) => process.stderr.write(s + "\n") });
      if (values.json) printJson(r);
      else print(`\n${renderBeforeAfter(r)}`);
      return 0;
    }
    case "journeys": {
      const J = await import("./journeyrun.ts");
      await initParsers();
      await (await import("./indexer.ts")).build(repo, {}); // a project just met has no index yet
      const db = connect(repo);
      if (J.journeysView(repo, db).journeys.length && !values.read) await J.runJourneys(repo, db, { names: rest, app: values.app, say: (s) => process.stderr.write(s + "\n") });
      const v = J.journeysView(repo, db);
      if (values.json) printJson(v);
      else print(J.renderJourneys(repo, v));
      return v.wrong || v.journeys.some((j) => j.steps.some((s) => s.stopped)) ? 1 : 0;
    }
    case "change": {
      const { changeView, renderChange } = await import("./change.ts");
      await initParsers();
      if (!values.read) await refresh(repo, connect(repo), (m) => process.stderr.write(`${m}\n`));
      await (await import("./api.ts")).refreshApi(repo, connect(repo));
      if (values.read) return 0; // for the page, which reads the API in a process of its own
      const v = await changeView(repo, connect(repo));
      if (values.explain !== undefined) {
        const e = await (await import("./explain.ts")).explain(repo, v, values.explain);
        if (values.json) printJson(e);
        else print([e.text, "", `Written by AI${e.tokens ? ` (${e.tokens} tokens)` : ""} from what \`cis change\` found. It can be wrong: check it there.`, ...(e.unfound.length ? [`It quotes words that weren't in what it was given: ${e.unfound.map((q) => `“${q}”`).join(", ")}`] : [])].join("\n"));
        return 0;
      }
      if (values.json) printJson(v);
      else print(renderChange(v));
      return 0;
    }
    case "noticed": {
      const { noticed, renderNoticed } = await import("./noticed.ts");
      if (!rest[0] || !values.test) fail('usage: cis noticed <function|file> --test "<command that runs its tests>" [--limit N]', 2);
      await initParsers();
      const r = await noticed(repo, connect(repo), rest[0], { test: values.test!, limit, say: (s) => process.stderr.write(s + "\n") });
      if (values.json) printJson(r);
      else print(`\n${renderNoticed(r)}`);
      return 0;
    }
    case "siblings": {
      const { families, renderFamily } = await import("./siblings.ts");
      const all = families(connect(repo));
      if (values.json) printJson(rest[0] ? all.filter((f) => [f.base, ...f.members.map((m) => m.name)].some((n) => n === rest[0] || n.endsWith(`.${rest[0]}`))) : all);
      else print(renderFamily(all, rest[0], limit ?? 30));
      return 0;
    }
    case "docs": {
      if (values.backtest) {
        const { docBacktest, renderDocBacktest } = await import("./docs.ts");
        const r = await docBacktest(repo);
        if (values.json) printJson(r);
        else print(renderDocBacktest(r));
        return 0;
      }
      const { staleDocRows, renderStaleDocs } = await import("./docs.ts");
      const { current } = await import("./infer.ts");
      const db = connect(repo);
      const rows = staleDocRows(db, { prefix: rest[0] }).map((r) => {
        const c = r.fid ? current(db, "doc", `${r.docPath}:${r.docLine}`, repo) : null;
        return { ...r, check: c ? { contradicts: /^contradicts:/i.test(c.text), text: c.text, model: c.model } : null };
      });
      if (values.json) printJson(rows);
      else print(renderStaleDocs(rows, limit ?? 30));
      return 0;
    }
    case "hunt": {
      const { huntTargets, renderHunt } = await import("./hunt.ts");
      const t = huntTargets(connect(repo), { app: values.app, limit: limit ?? 10 });
      if (values.json) printJson(t);
      else print(renderHunt(t));
      return 0;
    }
    case "tui": {
      const { runTui } = await import("./tui.ts");
      await runTui(repo, connect(repo));
      return 0;
    }
    case "view": {
      const { buildView, writeView } = await import("./viewer.ts");
      const db = connect(repo);
      const v = await buildView(repo, db, { app: values.app, depth: values.depth !== undefined ? Number(values.depth) : undefined });
      const path = writeView(repo, v.html);
      print(`Wrote ${path}: ${v.apps} app${v.apps === 1 ? "" : "s"}, ${v.files} files, ${v.flows} flows.`);
      if (!values["no-open"]) {
        const { spawn } = await import("node:child_process");
        const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
        spawn(opener, [path], { stdio: "ignore", detached: true }).unref();
      }
      return 0;
    }
    case "link": {
      const { deepLink, renderLink } = await import("./deeplink.ts");
      const target = rest.join(" ");
      const l = await deepLink(repo, connect(repo), target);
      if (values.json) printJson(l);
      else print(renderLink(l));
      if (values.open) {
        const { spawn } = await import("node:child_process");
        const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
        spawn(opener, [l.url], { stdio: "ignore", detached: true }).unref();
      }
      return 0;
    }
    case "action": {
      const { runAction } = await import("./action.ts");
      const r = await runAction(repo, { comment: !values["no-comment"] });
      print(r.lane ? `lane: ${r.lane}` : "index updated");
      return 0;
    }
    case "mcp": {
      const { serveMcp } = await import("./mcp.ts");
      await serveMcp(repo);
      return await new Promise<number>(() => {}); // stdio server: runs until the client disconnects
    }
    case "apps": {
      const db = connect(repo);
      const apps = views.appRows(db);
      if (values.json) printJson(apps);
      else {
        // the main app first; a folder of small apps (Supabase functions) as one line, like cis import
        const { appLines } = await import("./stack.ts");
        const screensOf = (n: string) => (db.prepare("SELECT COUNT(*) AS n FROM entries WHERE app = ? AND kind = 'screen'").get(n) as { n: number }).n;
        print(views.renderApps(apps, appLines(apps.map((a) => ({ name: a.name, dir: a.dir ?? "", files: a.files, functions: a.functions })), screensOf)));
      }
      return 0;
    }
    case "history": {
      const query = rest[0];
      if (!query) fail("history needs a function name, id or file path", 2);
      const db = connect(repo);
      const matches = views.findFunctions(db, query);
      // A function that no longer exists isn't in the current index; look it up by id in the history.
      const ids = matches.length ? matches.map((m) => m.id as string) : [query];
      if (ids.length > 1) {
        print(`${ids.length} functions match '${query}'; pick one by id:`);
        for (const id of ids.slice(0, 25)) print(`  ${id}`);
        return 2;
      }
      const events = views.historyEvents(db, ids[0]);
      if (!events) fail(`no history for '${ids[0]}' (new, uncommitted, or outside the replay window)`);
      if (values.json) printJson({ id: ids[0], events });
      else print(views.renderHistory(ids[0], events));
      return 0;
    }
    case "status": {
      const s = views.status(connect(repo));
      if (values.json) printJson(s);
      else {
        for (const [k, v] of Object.entries({ ...s, unread: s.unread.map(([p, n]) => `${p} (${n} line${n === 1 ? "" : "s"})`) })) {
          const label = k.replace(/[A-Z]/g, (c) => " " + c.toLowerCase());
          print(`${label.padEnd(22)} ${Array.isArray(v) ? v.join(", ") || "—" : v}`);
        }
      }
      return 0;
    }
    default:
      fail(`unknown command '${cmd}'\n\n${HELP}`, 2);
  }
}

export function run() {
  main(process.argv.slice(2)).then(
    // Not process.exit(): when stdout is a pipe, writes are asynchronous and exiting would cut large --json
    // output off at 64 KB. Setting the code lets Node exit once everything is flushed.
    (code) => {
      process.exitCode = code;
    },
    (e) => fail(e instanceof UserError ? e.message : (e?.stack ?? String(e))),
  );
}
