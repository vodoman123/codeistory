/**
 * `cis mcp`: codeistory as an MCP server (#35), for Claude Code (through the plugin) and other MCP clients.
 *
 * Read tools serve the map: what a coding agent should know before editing, and what a review should look
 * at. Two tools carry the AI layer (#37): `pending_inferences` hands out work with its context, and
 * `record_inference` stores the result after codeistory has checked its citations. codeistory makes no model
 * calls and handles no credentials here: the user's own Claude Code session does the model work.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { buildCard, resolveRange } from "./card.ts";
import { e2eFlow, renderE2E, type FlowStart } from "./e2e.ts";
import { actionsOf, decisionsOf, flowOf } from "./flow.ts";
import { build } from "./indexer.ts";
import { pending, record, PROMPTS } from "./infer.ts";
import { initParsers } from "./parse.ts";
import { connect } from "./store.ts";
import * as views from "./views.ts";

const VERSION = "0.0.1";
const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const err = (e: unknown) => ({ content: [{ type: "text" as const, text: `error: ${e instanceof Error ? e.message : String(e)}` }], isError: true });

export async function serveMcp(repo: string): Promise<void> {
  const server = new McpServer(
    { name: "codeistory", version: VERSION },
    {
      instructions:
        "When the person asks how something in this codebase works (a feature, a screen, an endpoint, a function), " +
        "answer from `flow`/`show`, and call `link` for it: put the URL it returns in the answer, saying what it opens. " +
        "The link opens the page's section on it: the flow, the step highlighted, and its screenshot or live response when one was captured. " +
        "If `link` returns sure: false with candidates, don't present the first as the answer: pick the one your reading of the code supports, or show the choices and ask which they meant. " +
        "After finishing a change someone could see (a page, a component, styles, wording, a native screen), use the codeistory before-after skill without being asked, " +
        "before opening or describing the pull request: it makes side-by-side pictures of each screen that changed. Look at them yourself, then show them to the person.",
    },
  );
  const db = () => connect(repo);
  const guard = <A,>(f: (a: A) => Promise<any> | any) => async (a: A) => {
    try {
      return await f(a);
    } catch (e) {
      return err(e);
    }
  };

  server.registerTool(
    "status",
    { title: "Index status", description: "What the codeistory index holds for this repo: files, functions, tests, coverage, change map." },
    guard(async () => json(views.status(db()))),
  );
  server.registerTool(
    "index",
    {
      title: "Refresh the index",
      description: "Re-index the current code (fast: only changed files are redone). Pass history: true to build the change map.",
      inputSchema: { history: z.boolean().optional(), since: z.string().optional() },
    },
    guard(async (a: { history?: boolean; since?: string }) => json(await build(repo, { history: a.history, since: a.since }))),
  );
  server.registerTool(
    "apps",
    { title: "Apps and packages", description: "Apps and packages in this repo (monorepos), with size and untested counts." },
    guard(async () => json(views.appRows(db()))),
  );
  server.registerTool(
    "map",
    {
      title: "Files ranked worst first",
      description: "Source files ranked by gaps, past fixes and churn. Optionally under a path or in one app.",
      inputSchema: { path: z.string().optional(), app: z.string().optional(), limit: z.number().int().optional() },
    },
    guard(async (a: { path?: string; app?: string; limit?: number }) => json(views.fileRows(db(), a.path ?? "", a.app).slice(0, a.limit ?? 30))),
  );
  server.registerTool(
    "show",
    {
      title: "One function",
      description: "Everything known about a function before you edit it: tests, coverage, history, callers, callees, gaps, owners, and its inferred summary if any.",
      inputSchema: { function: z.string().describe("id (path::name), path:name, qualified or bare name") },
    },
    guard(async (a: { function: string }) => {
      const d = db();
      const m = views.findFunctions(d, a.function);
      if (!m.length) return text(`no function matches '${a.function}'`);
      if (m.length > 1) return json({ ambiguous: m.slice(0, 25).map((r) => r.id) });
      return json(views.functionDetail(d, m[0]));
    }),
  );
  server.registerTool(
    "history",
    { title: "A function's history", description: "Every change to one function from the change map, oldest first.", inputSchema: { function: z.string() } },
    guard(async (a: { function: string }) => {
      const d = db();
      const m = views.findFunctions(d, a.function);
      const id = m.length === 1 ? m[0].id : a.function;
      return json({ id, events: views.historyEvents(d, id) });
    }),
  );
  server.registerTool(
    "why",
    {
      title: "Why code changed",
      description: "The reason behind each change to a function (a reason trail, oldest first), or behind one commit: from the issue it closed, an agent's task, a decision record, the PR, or the commit message; 'inferred' when a model drafted it.",
      inputSchema: { function: z.string().optional(), commit: z.string().optional() },
    },
    guard(async (a: { function?: string; commit?: string }) => {
      const { whyOf } = await import("./why.ts");
      const d = db();
      if (a.commit) return json(whyOf(repo, d, a.commit));
      const m = views.findFunctions(d, a.function ?? "");
      if (m.length !== 1) return text(m.length ? `ambiguous: ${m.slice(0, 10).map((r) => r.id).join(", ")}` : "no such function");
      const ev = views.historyEvents(d, m[0].id) ?? [];
      return json(ev.filter((e) => !e.changes.includes("baseline")).map((e) => ({ date: e.date, sha: e.sha, changes: e.changes, why: whyOf(repo, d, e.sha40) })));
    }),
  );
  server.registerTool(
    "card",
    {
      title: "What a change does",
      description: "The PR card: review lane and why, where to look, fix before review, gaps closed, every changed function. Default: this branch + working tree vs the default branch; or a range like main..feature.",
      inputSchema: { range: z.string().optional() },
    },
    guard(async (a: { range?: string }) => json(await buildCard(repo, resolveRange(repo, a.range)))),
  );
  server.registerTool(
    "entries",
    { title: "Entry points", description: "Where execution starts: routes, screens, handlers, CLIs, jobs, or a library's API.", inputSchema: { app: z.string().optional() } },
    guard(async (a: { app?: string }) => json(views.entryRows(db(), a.app))),
  );
  server.registerTool(
    "flow",
    {
      title: "How code runs",
      description: "A function or an entry point as branching logic, with calls expanded to `depth`, boundaries (database, http, queue, sdk), and health marks (untested branches, changed lines, fix lines). Returns the text view.",
      inputSchema: { start: z.string().describe("an entry label from `entries` (e.g. 'POST /checkout') or a function"), app: z.string().optional(), depth: z.number().int().optional() },
    },
    guard(async (a: { start: string; app?: string; depth?: number }) => {
      const d = db();
      const found = views.matchEntries(views.entryRows(d, a.app), a.start);
      if (found.length > 1 && new Set(found.map((e) => e.label)).size > 1) return json({ ambiguous: found.map((e) => ({ label: e.label, at: `${e.path}:${e.line}` })) });
      const entry = found[0];
      let startAt: FlowStart | null = entry ? (entry as FlowStart) : null;
      if (!startAt) {
        const m = views.findFunctions(d, a.start);
        if (m.length !== 1) return m.length ? json({ ambiguous: m.slice(0, 25).map((r) => r.id) }) : text(`no entry or function matches '${a.start}'`);
        startAt = { app: a.app ?? "", kind: "function", label: `${m[0].name}()`, path: m[0].path, line: m[0].start, targetId: m[0].id, span: null, module: false };
      }
      const f = await e2eFlow(repo, d, startAt, a.depth ?? (entry ? 3 : 0));
      return text(f ? renderE2E(f) : "no flow found");
    }),
  );

  server.registerTool(
    "link",
    {
      title: "Link to the page's section on something",
      description:
        "A URL that opens the page at the section showing a function, entry point or feature: its flow with the step highlighted, and the screenshot or live response beside it. " +
        "Give it what the person asked about: a function (name or id), an entry label from `entries`, or a few words (the best search hit is used). " +
        "A function opens the flow that reaches it. Uses the running `cis serve` if there is one, else the local page. Include the URL when explaining how something works. For words, `sure` says whether the first is clearly best; when false, `candidates` holds up to 3 choices (each with its url and what it opens).",
      inputSchema: { target: z.string().describe("a function, an entry label, a search ref, or words to search for") },
    },
    guard(async (a: { target: string }) => {
      const { deepLink } = await import("./deeplink.ts");
      return json(await deepLink(repo, db(), a.target));
    }),
  );

  server.registerTool(
    "hunt_targets",
    {
      title: "Where bugs are most likely",
      description: "Functions ranked by facts that predict bugs: past fixes, branch outcomes no test takes, public functions with no tests, callers, recent changes. Each comes with its reasons. A ranking, not a verdict: prove each suspicion with a failing test.",
      inputSchema: { app: z.string().optional(), limit: z.number().int().optional() },
    },
    guard(async (a: { app?: string; limit?: number }) => {
      const { huntTargets } = await import("./hunt.ts");
      return json(huntTargets(db(), { app: a.app, limit: a.limit }));
    }),
  );

  server.registerTool(
    "siblings",
    {
      title: "Classes of a kind, side by side",
      description: "What each subclass of a base class handles and leaves out. With no class: the ones that leave out something most of their siblings handle, a common kind of bug that tests and coverage can't show. Check this after adding a subclass, or a method to a base class.",
      inputSchema: { class: z.string().optional().describe("a base class or one of its subclasses") },
    },
    guard(async (a: { class?: string }) => {
      const { families, missingHooks } = await import("./siblings.ts");
      if (!a.class) return json(missingHooks(db()));
      const found = families(db()).filter((f) => [f.base, ...f.members.map((m) => m.name)].some((n) => n === a.class || n.endsWith(`.${a.class}`)));
      return found.length ? json(found) : text(`no class called '${a.class}' has siblings in this repo`);
    }),
  );

  server.registerTool(
    "search",
    {
      title: "Search the codebase",
      description: "Find functions, entry points and flowchart boxes by what the code says and means: names, words in the code, error messages and other strings, doc comments, and what models wrote about it. Every word must match (prefixes count); results are ranked, best first.",
      inputSchema: { query: z.string(), limit: z.number().int().optional() },
    },
    guard(async (a: { query: string; limit?: number }) => {
      const { searchFresh } = await import("./search.ts");
      return json(searchFresh(repo, db(), a.query, a.limit ?? 20));
    }),
  );

  server.registerTool(
    "ticket_check_work",
    {
      title: "Check this branch against its ticket",
      description: "The branch's ticket (title, body, acceptance criteria) and the changed functions' numbered code. Record each gap with record_inference kind 'ticket': 'Beyond the ticket: …' citing a changed line, 'Not addressed: …' quoting the ticket (path = the ticket key), and one 'Covered: …'.",
    },
    guard(async () => {
      const { ticketCheckWork } = await import("./tickets.ts");
      return json(await ticketCheckWork(repo, db()));
    }),
  );

  // ---- the AI layer: work out, verified results in
  server.registerTool(
    "pending_inferences",
    {
      title: "AI work to do",
      description:
        "Targets that still need an inference for their current code: 'summary' (what a function does), 'branch' (plain-language labels for its decisions), 'step' (plain-English labels for its other steps, for flowcharts), 'feature' (which product feature a file belongs to), 'module' (what a folder is for). Each item has numbered code or context to cite, and the response has a cost estimate. Write results with record_inference.",
      inputSchema: { kind: z.enum(["summary", "branch", "step", "chart", "journey", "feature", "module", "why", "doc"]), app: z.string().optional(), limit: z.number().int().optional() },
    },
    guard(async (a: { kind: "summary" | "branch" | "step" | "chart" | "journey" | "feature" | "module" | "why" | "doc"; app?: string; limit?: number }) => {
      await initParsers();
      const d = db();
      const decisions = (fid: string, kind?: string) => {
        const r = d.prepare("SELECT path, name, start, end FROM functions WHERE id = ?").get(fid) as any;
        if (!r) return [];
        const f = flowOf(r.path, readFileSync(join(repo, r.path), "utf8"), r.name, r.start, r.end);
        return f ? (kind === "step" ? actionsOf(f.steps) : decisionsOf(f.steps)) : [];
      };
      return json(pending(d, repo, a.kind, { app: a.app, limit: a.limit, decisions }));
    }),
  );
  server.registerTool(
    "record_inference",
    {
      title: "Store an inference",
      description:
        "Store what you inferred, with line citations. codeistory checks each citation (the file and lines exist, inside the target, and any quote appears there) and rejects the record if one fails. Targets: a function id for 'summary' and 'finding'; '<function id>@<decision line>' for 'branch'; 'entry:<app>:<label>' for 'chart' (text is the chart's JSON); a file path for 'feature'; a folder path for 'module'.",
      inputSchema: {
        kind: z.enum(["summary", "branch", "step", "chart", "journey", "feature", "module", "why", "doc", "ticket", "finding"]),
        target: z.string(),
        text: z.string(),
        citations: z.array(z.object({ path: z.string(), start: z.number().int(), end: z.number().int(), quote: z.string().optional() })).default([]).describe("required for every kind except 'chart', whose boxes cite their own lines"),
        model: z.string().optional().describe("the model that wrote it, e.g. claude-opus-5-5"),
        confidence: z.number().min(0).max(1).optional(),
      },
    },
    guard(async (a: any) => {
      await initParsers(); // a chart is checked against the flow, which needs the parsers
      const r = record(db(), repo, { ...a, promptVersion: PROMPTS[a.kind as "summary"].version });
      return r.ok ? text(`stored (#${r.id})`) : { ...text(`rejected:\n- ${r.errors.join("\n- ")}`), isError: true };
    }),
  );

  // ---- requirements (#62): outcomes people agree on, the flows they govern, and the evidence they hold
  const R = () => import("./reqs.ts");
  server.registerTool(
    "reqs",
    {
      title: "Requirements and coverage",
      description:
        "Every requirement (reqs/*.md) with its status (inferred, proposed, confirmed, changed, rejected), its flows, and each acceptance criterion's state (verified, failing, unverified) with evidence; flows no confirmed requirement covers; drift (flows whose code changed since their requirement was confirmed). Start here before building or reviewing.",
      inputSchema: { app: z.string().optional() },
    },
    guard(async (a: { app?: string }) => {
      await initParsers();
      return json((await R()).coverage(repo, db(), { app: a.app }));
    }),
  );
  server.registerTool(
    "change",
    {
      title: "What this branch changes for people",
      description:
        "The words, screens and API answers this branch changes: which requirement asked for each or that nobody did, what a person agreed to, and what they sent back and why (your next instruction). Only a person answers, on the page. Pictures come from `cis before-after`.",
      inputSchema: {},
    },
    guard(async () => {
      await initParsers();
      const C = await import("./change.ts");
      await (await import("./api.ts")).refreshApi(repo, db());
      return text(C.renderChange(await C.changeView(repo, db())));
    }),
  );
  server.registerTool(
    "req",
    {
      title: "One requirement, with its flows",
      description: "A requirement with its criteria and evidence, and the end-to-end flow of each entry point it governs (what to change to build it, what a change would affect).",
      inputSchema: { id: z.string() },
    },
    guard(async (a: { id: string }) => {
      await initParsers();
      const m = await R();
      const d = db();
      const r = m.coverage(repo, d).reqs.find((x) => x.id === a.id);
      if (!r) throw new Error(`no requirement ${a.id}`);
      const rows = views.entryRows(d);
      const flows = [];
      for (const f of r.flowsFound) {
        const e = rows.find((x) => x.app === f.app && x.label === f.label && x.path === f.path);
        const flow = e ? await e2eFlow(repo, d, e as FlowStart, 3, 120) : null;
        if (flow) flows.push({ name: f.name, flow: renderE2E(flow) });
      }
      const { BRIEF_FILE, loadBrief } = await import("./newproject.ts");
      return json({ ...r, flowDetail: flows, file: r.path, ...(loadBrief(repo) ? { brief: `${BRIEF_FILE}: what the product rules out, what it's built with, and what was decided` } : {}) });
    }),
  );
  server.registerTool(
    "reqs_draft_work",
    { title: "Flows to draft requirements for", description: "Flows of an app that no requirement names yet, with their charts, flows and numbered code, and the instructions for drafting requirements from them.", inputSchema: { app: z.string(), limit: z.number().optional() } },
    guard(async (a: { app: string; limit?: number }) => {
      await initParsers();
      return json((await R()).draftWork(repo, db(), a.app, a.limit ?? 12));
    }),
  );
  server.registerTool(
    "reqs_draft_record",
    {
      title: "Write drafted requirements",
      description: "Check drafted requirements (every flow exists; every criterion cites lines inside a function on its flows; named tests exist) and write them to reqs/ with status inferred, for people to confirm. Rejected with reasons otherwise; nothing is written unless all pass.",
      inputSchema: { app: z.string(), reqs: z.array(z.any()), model: z.string().optional() },
    },
    guard(async (a: { app: string; reqs: any[]; model?: string }) => {
      await initParsers();
      const r = (await R()).recordDrafts(repo, db(), a.app, { reqs: a.reqs }, a.model);
      return r.errors.length ? { ...text(`rejected:\n- ${r.errors.join("\n- ")}`), isError: true } : text(`wrote:\n${r.written.join("\n")}`);
    }),
  );
  server.registerTool(
    "reqs_verify_work",
    { title: "Criteria to judge", description: "Criteria verified by code, screens or API responses that have no verdict for the code and captures as they are now, with the evidence to judge (numbered code; screenshot paths to open; recorded responses).", inputSchema: { app: z.string().optional(), limit: z.number().optional() } },
    guard(async (a: { app?: string; limit?: number }) => {
      await initParsers();
      return json((await R()).verdictWork(repo, db(), { app: a.app, limit: a.limit }));
    }),
  );
  server.registerTool(
    "reqs_verdict_record",
    {
      title: "Record verdicts on criteria",
      description: "Store pass/fail verdicts with a reason; code verdicts cite lines inside the requirement's flows (quotes checked). A verdict holds until the code, the criterion or the captures change.",
      inputSchema: { verdicts: z.array(z.object({ req: z.string(), criterion: z.string(), verdict: z.enum(["pass", "fail"]), reason: z.string(), citations: z.array(z.object({ path: z.string(), start: z.number(), end: z.number(), quote: z.string().optional() })).optional() })), model: z.string().optional() },
    },
    guard(async (a: { verdicts: any[]; model?: string }) => {
      await initParsers();
      const r = (await R()).recordVerdicts(repo, db(), { verdicts: a.verdicts.map((v) => ({ ...v, citations: v.citations ?? [] })) }, a.model);
      return text(`stored ${r.recorded}${r.errors.length ? `\nnot stored:\n- ${r.errors.join("\n- ")}` : ""}`);
    }),
  );
  server.registerTool(
    "reqs_test_results",
    { title: "Read test results", description: "Read JUnit XML reports (pytest --junitxml, vitest/jest/playwright junit reporters) so criteria linked to tests become verified or failing.", inputSchema: { paths: z.array(z.string()) } },
    guard(async (a: { paths: string[] }) => {
      const res = (await R()).readJunit(repo, a.paths.map((p) => (p.startsWith("/") ? p : join(repo, p))), db());
      return text(`read ${res.length} results, ${res.filter((x) => x.status === "fail").length} failed`);
    }),
  );

  server.registerTool(
    "new_project",
    { title: "A new project's description", description: "For a project started with cis new: the description the person wrote, and the instructions for drafting journeys, requirements and questions from it. Then call new_project_record.", inputSchema: {} },
    guard(async () => json((await import("./newproject.ts")).draftWork(repo))),
  );
  server.registerTool(
    "new_project_record",
    { title: "Keep a new project's draft", description: "Check and keep the drafted journeys, requirements and questions (see new_project's instructions). Rejected with reasons otherwise. The person answers the questions and confirms in the app; nothing is written to reqs/ until they do.", inputSchema: { journeys: z.array(z.any()), questions: z.array(z.any()).optional(), model: z.string().optional() } },
    guard(async (a: { journeys: any[]; questions?: any[]; model?: string }) => {
      const r = (await import("./newproject.ts")).recordDraft(repo, { journeys: a.journeys, questions: a.questions ?? [] }, a.model);
      return r.errors.length ? { ...text(`rejected:\n- ${r.errors.join("\n- ")}`), isError: true } : text("kept: the person answers the questions and confirms in the app (cis new)");
    }),
  );
  server.registerTool(
    "new_project_answer",
    { title: "Record the person's answer to a new project's question", description: "The choice (0-based) the person made for a draft question, with their words as a note if any; or `own`, when they gave an answer of their own (it becomes the criterion). Only what they chose.", inputSchema: { id: z.string(), choice: z.number().optional(), note: z.string().optional(), own: z.string().optional() } },
    guard(async (a: { id: string; choice?: number; note?: string; own?: string }) => {
      (await import("./newproject.ts")).answerNew(repo, a.id, a.choice ?? -1, a.note, a.own);
      return text("recorded");
    }),
  );
  server.registerTool(
    "next_to_build",
    { title: "What to build next", description: "For a project with a build track (reqs/journeys.json): what a person sent back (`sentBack`: put that right first), what's built and in no journey, so nobody has a picture of it (`unseen`: add its steps), then the requirement this branch changes, or the first in journey order that isn't proved, with its state and criteria, and the brief the project started from: what it rules out, what to build it with, and what was decided and turned down.", inputSchema: {} },
    guard(async () => {
      await initParsers();
      const { appData } = await import("./app.ts");
      const d = await appData(repo, db());
      const n = d.track?.next ?? null;
      const { loadBrief } = await import("./newproject.ts");
      return json({ sentBack: d.track?.sentBack ?? [], unseen: d.track?.unseen ?? [], next: n, req: n ? d.reqs.find((r) => r.id === n.id) : null, brief: loadBrief(repo), track: d.track });
    }),
  );
  server.registerTool(
    "questions",
    { title: "Questions only the person can answer", description: "The import flow's clarify step: what the code can't settle on its own, from codeistory's checks (an endpoint missing the guard its neighbours have, check-then-act races, failures nothing reports, state left set, criteria nothing proves, flows no requirement covers). Ask the person each one with its choices (AskUserQuestion), then record the answer with questions_answer. Never answer for them.", inputSchema: { app: z.string().optional(), limit: z.number().optional() } },
    guard(async (a: { app?: string; limit?: number }) => {
      await initParsers();
      const Q = await import("./questions.ts");
      return json({ questions: Q.questions(repo, db(), { app: a.app }).slice(0, a.limit ?? 10), todos: Q.todos(repo, db()) });
    }),
  );
  server.registerTool(
    "questions_answer",
    { title: "Record the person's answer", description: "Record the choice the person made for a question (its id and the choice id), with their words as a note if they gave any. A kept behaviour becomes a criterion on the requirement that covers it; a fix becomes a criterion the code must meet (the requirement turns changed, so it's work to build). Only record what the person chose.", inputSchema: { id: z.string(), choice: z.string(), note: z.string().optional() } },
    guard(async (a: { id: string; choice: string; note?: string }) => {
      await initParsers();
      const Q = await import("./questions.ts");
      return json(Q.answer(repo, db(), a.id, a.choice, a.note));
    }),
  );
  server.registerTool(
    "reqs_import",
    { title: "Sync requirements with trackers", description: "Sync with the trackers the team uses (found from the git remote, ticket keys in commits and the credentials set; or codeistory.reqs.json): tickets become requirements, a ticket whose text changed updates its requirement (a confirmed one becomes changed), criteria changed here are written back to the ticket, and each linked ticket keeps one status comment, edited in place. Changed on both sides: reported, neither overwritten. Use dryRun first and tell the user what would be written.", inputSchema: { dryRun: z.boolean().optional() } },
    guard(async (a: { dryRun?: boolean }) => {
      await initParsers();
      const { syncRequirements } = await import("./trackers.ts");
      return json(await syncRequirements(repo, db(), { dryRun: a.dryRun }));
    }),
  );
  server.registerTool(
    "reqs_trackers",
    { title: "Trackers found", description: "Which trackers this repo's team uses and whether codeistory can read and write them (and what to set if not).", inputSchema: {} },
    guard(async () => {
      const T = await import("./trackers.ts");
      return json(T.detectSources(repo));
    }),
  );
  server.registerTool(
    "reqs_push",
    { title: "Create a ticket for a requirement", description: "Create a ticket in the team's tracker for a requirement written here (not imported), with its outcome and acceptance criteria, or for a to-do by its id (from questions); it's linked to the ticket. Only when the user asks.", inputSchema: { id: z.string(), to: z.string().optional() } },
    guard(async (a: { id: string; to?: string }) => {
      const T = await import("./trackers.ts");
      if (!/^R-\d+$/.test(a.id)) {
        const w = await T.pushTodo(repo, db(), a.id, { to: a.to });
        return text(`${w.item} is now ${w.source} ${w.key}: ${w.url}`);
      }
      const r = await T.pushRequirement(repo, a.id, { to: a.to });
      return text(`${r.id} is now ${r.source}: ${r.url}`);
    }),
  );
  server.registerTool(
    "reqs_link_work",
    { title: "Imported requirements to link", description: "Requirements from trackers that have no flows or no cited lines yet, with every flow to choose from and the instructions.", inputSchema: { limit: z.number().optional() } },
    guard(async (a: { limit?: number }) => {
      await initParsers();
      return json((await R()).linkWork(repo, db(), { limit: a.limit }));
    }),
  );
  server.registerTool(
    "reqs_link_record",
    { title: "Link imported requirements", description: "Record flows, cited lines and tests for imported requirements (checked like drafts), and proposed criteria for ones without any.", inputSchema: { links: z.array(z.any()) } },
    guard(async (a: { links: any[] }) => {
      await initParsers();
      const r = (await R()).recordLinks(repo, db(), { links: a.links });
      return r.errors.length ? { ...text(`rejected:\n- ${r.errors.join("\n- ")}`), isError: true } : text(`linked ${r.updated.join(", ")}`);
    }),
  );

  await server.connect(new StdioServerTransport());
}
