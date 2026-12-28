/**
 * `cis action`: the card on every PR, from CI (#9). Used by action.yml at the repo root.
 *
 * - pull_request: index, build the card for base...head, and keep ONE comment on the PR (found by a hidden
 *   marker, edited in place on every push). In the careful lane, add a `lane:careful` label and request review
 *   from the CODEOWNERS of the changed files.
 * - merge_group: build the card for the queued merge and write it to the job summary.
 * - push to the default branch: update the index and change map, so the next card has history.
 * Always: the card goes to $GITHUB_STEP_SUMMARY, and the lane is an output (`lane`) workflows can branch on.
 *
 * Auth is the workflow's GITHUB_TOKEN. No model calls here: AI review runs through the plugin or an API key.
 */

import { appendFileSync, readFileSync } from "node:fs";
import { buildCard, renderCard, type Card } from "./card.ts";
import * as gitlog from "./gitlog.ts";
import { build } from "./indexer.ts";
import * as owners from "./owners.ts";
import * as accept from "./accept.ts";
import { resolve } from "node:path";

export const MARKER = "<!-- codeistory-card -->";

type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<any>; text(): Promise<string> }>;

export interface GitHub {
  api: string;
  repo: string; // owner/name
  token: string;
  fetch: Fetch;
}

async function gh(g: GitHub, method: string, path: string, body?: unknown): Promise<any> {
  const res = await g.fetch(`${g.api}${path}`, {
    method,
    headers: { authorization: `Bearer ${g.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`GitHub ${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

const LANE_WORD: Record<string, string> = { quick: "Quick lane", normal: "Normal lane", careful: "Careful lane" };

/** The card as a PR comment: headline, where to look, fix before review, findings, and the rest folded. */
export function cardMarkdown(card: Card): string {
  const lines: string[] = [MARKER];
  // outcomes first: what the change does to what people agreed, before the code (#70)
  if (card.outcomes?.length) lines.push(...outcomeMarkdown(card.outcomes), "");
  if (card.requirements?.reached.length) lines.push(`${card.requirements.reached.join(", ")} use${card.requirements.reached.length === 1 ? "s" : ""} code this changes further down, and ${card.requirements.reached.length === 1 ? "isn't" : "aren't"} proved for it.`, "");
  const lane = LANE_WORD[card.lane.lane];
  lines.push(`### ${lane}${card.laneReasons.length ? ` · ${card.laneReasons.join(" · ")}` : ""}`);
  const c = card.counts;
  const parts = [c.added && `${c.added} added`, c.changed && `${c.changed} changed`, c.renamed && `${c.renamed} renamed`, c.removed && `${c.removed} removed`].filter(Boolean);
  lines.push(`${card.files} file${card.files === 1 ? "" : "s"} · ${card.items.length} function${card.items.length === 1 ? "" : "s"}${parts.length ? `: ${parts.join(", ")}` : ""}`, "");
  if (card.whereToLook.length) {
    lines.push("**Where to look**", "", "| | Function | Why |", "|---|---|---|");
    card.whereToLook.forEach((w, i) => lines.push(`| ${i + 1} | \`${w.name}()\` in \`${w.path}\` | ${w.reason} |`));
    lines.push("");
  }
  if (card.fixBeforeReview.length) {
    lines.push("**Fix before review**", "");
    for (const f of card.fixBeforeReview.slice(0, 10)) lines.push(`- \`${f.name}()\` ${f.problem.startsWith("no ") ? "has " + f.problem : f.problem}`);
    if (card.fixBeforeReview.length > 10) lines.push(`- … ${card.fixBeforeReview.length - 10} more`);
    lines.push("");
  }
  if (card.findings.length) {
    lines.push("**Review findings** (inferred by AI review, never part of the lane)", "");
    for (const f of card.findings.slice(0, 5)) {
      const at = f.citations[0] ? `${f.citations[0].path}:${f.citations[0].start}` : f.path;
      lines.push(`- \`${f.name}()\` ${f.text} (\`${at}\`${f.confidence !== null ? `, ${Math.round(f.confidence * 100)}%` : ""})`);
    }
    lines.push("");
  }
  if (card.closed.length) {
    lines.push(`**Closed:** ${card.closed.slice(0, 6).map((x) => `\`${x.name}()\` ${x.what}`).join(" · ")}${card.closed.length > 6 ? " · …" : ""}`, "");
  }
  if (card.items.length) {
    lines.push("<details><summary>Every changed function</summary>", "", "```text", renderCard(card, true).split("\n").slice(renderCard(card, true).split("\n").indexOf("Changed") + 1).join("\n").trim(), "```", "</details>", "");
  }
  lines.push(`<sub>codeistory · lanes v${card.lane.version} (docs/LANES.md) · base ${card.base.sha.slice(0, 7)}</sub>`);
  return lines.join("\n");
}

export function outcomeMarkdown(os: import("./accept.ts").Outcome[]): string[] {
  const { wordsMarkdown } = accept;
  const proved = os.reduce((n, o) => n + o.proved, 0);
  const of = os.reduce((n, o) => n + o.of, 0);
  const failing = os.filter((o) => o.failing.length);
  const waiting = os.filter((o) => o.accepted === false);
  const head = [`This change touches ${os.length} requirement${os.length === 1 ? "" : "s"}.`, `${proved} of ${of} criteria proved.`];
  if (failing.length) head.push(`**${failing.map((o) => `${o.id} ${o.failing.join(", ")}`).join("; ")} ${failing.reduce((n, o) => n + o.failing.length, 0) === 1 ? "fails" : "fail"}.**`);
  for (const o of os.filter((x) => x.gone.length)) head.push(`**${o.gone.join(", ")} is gone: ${o.id} says it should be there.**`);
  if (waiting.length) head.push(`Waiting on product OK for ${waiting.map((o) => o.id).join(", ")}.`);
  const out = ["### Outcome review", head.join(" "), "", "| Requirement | What changes | Proved | Product OK |", "|---|---|---|---|"];
  for (const o of os) {
    const what = o.changes.length ? o.changes.map((c) => `${c.id}${c.kind === "added" ? " (new)" : c.kind === "removed" ? " (removed)" : ""}: ${wordsMarkdown(c.words)}`).join("<br>") : o.codeOnly ? "Its code changed; its criteria didn't" : "New requirement";
    const ok = o.accepted === null ? "—" : o.accepted ? `✓ accepted${o.agreedBy ? ` (${o.agreedBy.replace(/[|*_`<>\\]/g, "")})` : ""}` : "waiting";
    out.push(`| **${o.id}** ${o.title.replace(/\|/g, "\\|")} | ${what} | ${o.failing.length ? `✗ ${o.proved}/${o.of}` : `${o.proved}/${o.of}`} | ${ok} |`);
  }
  const why = os.flatMap((o) => o.why);
  if (why.length) out.push("", ...why.map((w) => `- ${w.replace(/[<>|]/g, "")}.`));
  out.push("", "<sub>Proved: by tests codeistory read from this run's JUnit report, or captures it took itself; a model's reading never counts alone. Accepted: these exact words are on record in `reqs/agreed/`; the name there is a claim, so on a team an approval on this pull request is what says who agreed. Accept or send back in `cis serve` (Inbox).</sub>");
  return out;
}

/** Two checks on outcomes: whether agreed criteria still hold, and (opt-in) whether changed ones were accepted. */
export async function outcomeChecks(g: GitHub, headSha: string, os: import("./accept.ts").Outcome[], productOk: boolean, say: (m: string) => void): Promise<void> {
  const failing = os.filter((o) => o.failing.length);
  const unproved = os.filter((o) => o.proved < o.of);
  const gone = os.filter((o) => o.gone.length);
  const runs: unknown[] = [
    {
      name: "codeistory · outcomes",
      head_sha: headSha,
      status: "completed",
      // a criterion people agreed to that now fails is the one thing worth stopping for
      conclusion: failing.length || gone.length ? "failure" : unproved.length ? "neutral" : "success",
      output: { title: failing.length ? `${failing.map((o) => `${o.id} ${o.failing.join(", ")}`).join("; ")} fail` : gone.length ? gone.map((o) => `${o.id}: ${o.gone.join(", ")} is gone`).join("; ") : unproved.length ? `${unproved.length} requirement${unproved.length === 1 ? "" : "s"} not fully proved` : "Every agreed criterion it touches holds", summary: outcomeMarkdown(os).join("\n").slice(0, 65000) },
    },
  ];
  if (productOk) {
    const waiting = os.filter((o) => o.accepted === false);
    runs.push({ name: "codeistory · product OK", head_sha: headSha, status: "completed", conclusion: waiting.length ? "action_required" : "success", output: { title: waiting.length ? `Waiting on product OK for ${waiting.map((o) => o.id).join(", ")}` : "Every changed requirement is accepted", summary: "A requirement whose words this change edits is accepted when a person agrees to them (Accept in cis serve, or cis reqs confirm) and the file that adds to reqs/agreed/ is committed to the branch." } });
  }
  for (const r of runs) {
    try {
      await gh(g, "POST", `/repos/${g.repo}/check-runs`, r);
    } catch (e) {
      say(`no outcome check (needs \`checks: write\`): ${e instanceof Error ? e.message.split("\n")[0] : e}`);
      return;
    }
  }
}

/** Create the card comment, or edit the one already there. Returns the comment id. */
export async function upsertComment(g: GitHub, pr: number, body: string): Promise<number> {
  for (let page = 1; page < 20; page++) {
    const comments = (await gh(g, "GET", `/repos/${g.repo}/issues/${pr}/comments?per_page=100&page=${page}`)) as { id: number; body: string }[];
    const mine = comments.find((c) => c.body?.includes(MARKER));
    if (mine) {
      await gh(g, "PATCH", `/repos/${g.repo}/issues/comments/${mine.id}`, { body });
      return mine.id;
    }
    if (comments.length < 100) break;
  }
  const created = await gh(g, "POST", `/repos/${g.repo}/issues/${pr}/comments`, { body });
  return created.id;
}

/** Careful lane: label it and ask the code owners of the changed files. Other lanes: drop the label. */
export async function applyLane(g: GitHub, pr: number, card: Card, codeowners: owners.Rule[], author: string): Promise<{ labeled: boolean; reviewers: string[]; teams: string[] }> {
  const label = "lane:careful";
  if (card.lane.lane !== "careful") {
    try {
      await gh(g, "DELETE", `/repos/${g.repo}/issues/${pr}/labels/${encodeURIComponent(label)}`);
    } catch {
      /* wasn't there */
    }
    return { labeled: false, reviewers: [], teams: [] };
  }
  await gh(g, "POST", `/repos/${g.repo}/issues/${pr}/labels`, { labels: [label] });
  const paths = [...new Set(card.items.map((i) => i.path))];
  const all = new Set(paths.flatMap((p) => owners.ownersFor(codeowners, p)));
  const reviewers = [...all].filter((o) => o.startsWith("@") && !o.includes("/")).map((o) => o.slice(1)).filter((u) => u.toLowerCase() !== author.toLowerCase());
  const teams = [...all].filter((o) => o.startsWith("@") && o.includes("/")).map((o) => o.split("/")[1]);
  if (reviewers.length || teams.length) {
    await gh(g, "POST", `/repos/${g.repo}/pulls/${pr}/requested_reviewers`, { reviewers, team_reviewers: teams });
  }
  return { labeled: true, reviewers, teams };
}

/** A check named after the lane, so it shows in the PR's checks list and branch protection can see it. */
export async function laneCheck(g: GitHub, headSha: string, card: Card, md: string, say: (m: string) => void): Promise<boolean> {
  try {
    await gh(g, "POST", `/repos/${g.repo}/check-runs`, {
      name: `codeistory · ${card.lane.lane} lane`,
      head_sha: headSha,
      status: "completed",
      conclusion: "neutral", // a lane informs review; it never blocks a merge by itself
      output: { title: `${LANE_WORD[card.lane.lane]}${card.laneReasons.length ? `: ${card.laneReasons.join(", ")}` : ""}`, summary: md.slice(0, 65000) },
    });
    return true;
  } catch (e) {
    say(`no lane check (needs \`checks: write\`): ${e instanceof Error ? e.message.split("\n")[0] : e}`);
    return false;
  }
}

function output(name: string, value: string) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

function summary(text: string) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n");
}

/** The whole action, driven by the GitHub event the workflow ran on. */
export async function runAction(repo: string, opts: { comment?: boolean; fetch?: Fetch; say?: (m: string) => void } = {}): Promise<{ lane: string | null }> {
  const say = opts.say ?? ((m: string) => process.stderr.write(m + "\n"));
  const event = process.env.GITHUB_EVENT_NAME ?? "";
  const payload = process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")) : {};
  const g: GitHub = {
    api: process.env.GITHUB_API_URL ?? "https://api.github.com",
    repo: process.env.GITHUB_REPOSITORY ?? "",
    token: process.env.GITHUB_TOKEN ?? process.env.INPUT_TOKEN ?? "",
    fetch: opts.fetch ?? (globalThis.fetch as unknown as Fetch),
  };

  if (event === "push") {
    const stats = await build(repo, { history: true, since: process.env.INPUT_SINCE || undefined, progress: say });
    summary(`codeistory: indexed ${stats.functions} functions; change map ${stats.history ? `${stats.history.commits} new commits` : "unchanged"}.`);
    output("lane", "");
    return { lane: null };
  }

  let base: string;
  let head: string;
  let pr: number | null = null;
  if (event === "pull_request" || event === "pull_request_target") {
    base = payload.pull_request.base.sha;
    head = payload.pull_request.head.sha;
    pr = payload.pull_request.number;
  } else if (event === "merge_group") {
    base = payload.merge_group.base_sha;
    head = payload.merge_group.head_sha;
  } else {
    throw new Error(`codeistory action: unsupported event '${event}' (pull_request, merge_group or push)`);
  }
  // A shallow checkout can't see the base: the workflow should check out with fetch-depth: 0.
  const mb = gitlog.mergeBase(repo, base, head);
  if (!mb) throw new Error("no merge-base between base and head: check out with `fetch-depth: 0`");
  await build(repo, { progress: say });
  // test results from this run, so criteria are proved for the code under review
  if (process.env.INPUT_JUNIT) {
    const { loadReqs, readJunit } = await import("./reqs.ts");
    const { connect } = await import("./store.ts");
    const { existsSync } = await import("node:fs");
    const paths = process.env.INPUT_JUNIT.split(/[,\n]/).map((p) => p.trim()).filter(Boolean).map((p) => resolve(repo, p)).filter((p) => existsSync(p));
    if (paths.length) {
      const db = connect(repo);
      say(`read ${readJunit(repo, paths, db, { justRan: true }).length} test results`);
      // tests this pull request edited: the base's version has to pass as well
      const { runBaseTests, setupLine } = await import("./basetests.ts");
      const { loadAgreed } = await import("./agreed.ts");
      const { initParsers } = await import("./parse.ts");
      await initParsers();
      const b = await runBaseTests(repo, db, { ref: "the base branch", sha: mb, branch: null }, loadReqs(repo), loadAgreed(repo), { setup: true });
      if (b.setup?.tests.length) say(setupLine(b.setup, "the base branch"));
      if (b.ran || b.note) say(`the base branch's version of the tests this changes: ${b.ran} run${b.failed.length ? `, ${b.failed.join(", ")} failed` : ""}${b.note ? ` (${b.note})` : ""}`);
      db.close();
    }
  }
  const lanes = process.env.INPUT_LANES ? Number(process.env.INPUT_LANES) : undefined;
  const card = await buildCard(repo, { base: mb, head, baseRef: "base", headRef: "head" }, { lanes });
  const md = cardMarkdown(card);
  summary(md);
  output("lane", card.lane.lane);
  if (g.token) await laneCheck(g, head, card, md, say);
  if (g.token && card.outcomes?.length) await outcomeChecks(g, head, card.outcomes, process.env.INPUT_PRODUCT_OK === "true", say);
  if (pr !== null && opts.comment !== false && g.token) {
    const id = await upsertComment(g, pr, md);
    say(`card comment ${id} updated on #${pr}`);
    const rules = owners.load(repo, (p) => gitlog.showFile(repo, head, p));
    const lane = await applyLane(g, pr, card, rules, payload.pull_request?.user?.login ?? "");
    if (lane.labeled) say(`careful lane: labeled; review requested from ${[...lane.reviewers, ...lane.teams].join(", ") || "no code owners"}`);
  }
  return { lane: card.lane.lane };
}
