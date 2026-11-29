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
  const lanes = process.env.INPUT_LANES ? Number(process.env.INPUT_LANES) : undefined;
  const card = await buildCard(repo, { base: mb, head, baseRef: "base", headRef: "head" }, { lanes });
  const md = cardMarkdown(card);
  summary(md);
  output("lane", card.lane.lane);
  if (g.token) await laneCheck(g, head, card, md, say);
  if (pr !== null && opts.comment !== false && g.token) {
    const id = await upsertComment(g, pr, md);
    say(`card comment ${id} updated on #${pr}`);
    const rules = owners.load(repo, (p) => gitlog.showFile(repo, head, p));
    const lane = await applyLane(g, pr, card, rules, payload.pull_request?.user?.login ?? "");
    if (lane.labeled) say(`careful lane: labeled; review requested from ${[...lane.reviewers, ...lane.teams].join(", ") || "no code owners"}`);
  }
  return { lane: card.lane.lane };
}
