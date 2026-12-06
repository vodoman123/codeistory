/**
 * Requirements from the trackers teams already use (#63): GitHub Issues, GitLab, Jira, Linear, Azure Boards,
 * Shortcut. Each feature, story or epic becomes a requirement in reqs/, linked back to its ticket, with its
 * acceptance criteria read from the ticket: a dedicated field (Azure Boards, a Jira custom field), an
 * "Acceptance criteria" section, a checklist, or Given/When/Then lines.
 *
 * The tracker owns the words; codeistory owns the links (flows, tests, evidence) and the status. On re-sync a
 * ticket whose text changed updates its requirement, and one people had confirmed becomes `changed`: what was
 * agreed moved, so the code must follow. Flows are linked from history first: commits that name the ticket
 * (PROJ-123, #42) changed functions, and the flows that run them built it. What history can't link, a model
 * links (reqs_link_work), with citations checked.
 *
 * Config, codeistory.reqs.json (no secrets: credentials come from the environment):
 *   { "sources": [
 *       { "type": "github", "repo": "owner/name", "labels": ["enhancement"], "state": "open" },
 *       { "type": "jira", "jql": "project = PAY AND issuetype in (Story, Epic)", "acceptanceField": "customfield_10050" },
 *       { "type": "linear", "team": "PAY" },
 *       { "type": "gitlab", "project": "group/app", "labels": ["feature"] },
 *       { "type": "azure", "query": "[System.WorkItemType] = 'User Story'" },
 *       { "type": "shortcut", "query": "type:feature" } ],
 *     "app": "backend" }                         the app imported requirements belong to, when there's one
 * Credentials: GITHUB_TOKEN (or `gh` login) · GITLAB_TOKEN [GITLAB_URL] · JIRA_URL, JIRA_EMAIL, JIRA_API_TOKEN ·
 * LINEAR_API_KEY · AZURE_DEVOPS_ORG, AZURE_DEVOPS_PROJECT, AZURE_DEVOPS_TOKEN · SHORTCUT_API_TOKEN.
 *
 * Without a config file the trackers are found (#65): the git remote (GitHub, GitLab, Azure Repos), the ticket
 * keys commits and branches already mention (PAY-12: Jira or Linear; AB#12: Azure Boards; sc-12: Shortcut), and
 * the credentials already set or logged in.
 *
 * Sync goes both ways. Each requirement remembers what the ticket said and what its criteria were at the last
 * sync (`synced: <ticket> <criteria>`). A ticket that changed is pulled; criteria that changed here (an answered
 * question, an edit in the page) are pushed to the ticket (tracker-write.ts); both changed is a conflict, and
 * neither side is overwritten. Each linked ticket also gets one status comment, edited in place when what's
 * proved changes. "write": false on a source, or --dry-run, keeps it read-only.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { flowsOfRepo, loadReqs, nextId, pathFor, saveReq, type Criterion, type Req } from "./reqs.ts";
import { UserError, type DB } from "./store.ts";
import { githubRepo, syncTickets } from "./tickets.ts";

export const SOURCES_FILE = "codeistory.reqs.json";
const SYNC_FILE = join(".codeistory", "reqs-sync.json");

export type SourceType = "github" | "gitlab" | "jira" | "linear" | "azure" | "shortcut";
export interface SourceConfig {
  type: SourceType;
  repo?: string;
  labels?: string[];
  state?: "open" | "all";
  jql?: string;
  acceptanceField?: string;
  team?: string;
  project?: string;
  query?: string;
  limit?: number;
  org?: string; // Azure DevOps organisation
  issueType?: string; // what to create: Story (Jira), User Story (Azure Boards)
  excludeLabels?: string[];
  write?: boolean; // false: read only
  comment?: boolean; // false: no status comment
}
export interface Ticket {
  source: SourceType;
  key: string; // PAY-123, #42, ENG-7
  url: string;
  title: string;
  body: string; // plain text
  status: string; // as the tracker says it
  kind: string; // story, epic, issue
  epic: string | null;
  acceptance: string | null; // a dedicated acceptance criteria field, when the tracker has one
  id: string; // what the tracker's API addresses it by: issue number, iid, key, UUID, work item id
  raw?: any; // the tracker's own form of the description, for writing back without losing formatting
}

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;
const need = (env: Env, ...names: string[]) => {
  const miss = names.filter((n) => !env[n]);
  if (miss.length) throw new UserError(`set ${miss.join(", ")} to read from it`);
};
async function getJson(f: Fetch, url: string, init: RequestInit = {}): Promise<any> {
  const res = await f(url, { ...init, headers: { accept: "application/json", ...(init.headers as any) } });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  return res.json();
}

/** Jira's document format, or HTML from Azure Boards, as plain text with list items on their own lines. */
export function adfText(node: any): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (node.type === "text") return node.text ?? "";
  const inner = (node.content ?? []).map(adfText).join(node.type === "paragraph" || node.type === "listItem" ? "" : "");
  if (node.type === "listItem") return `- ${inner.trim()}\n`;
  if (node.type === "heading") return `## ${inner.trim()}\n`;
  if (node.type === "paragraph") return `${inner}\n`;
  if (node.type === "hardBreak") return "\n";
  return inner;
}
export function htmlText(html: string): string {
  return html
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|h\d|li|ul|ol)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Acceptance criteria in a ticket: its acceptance field; else the list under an "Acceptance criteria" heading;
 * else its checklist; else its Given/When/Then scenarios (one criterion each). The outcome is the text before
 * them.
 */
export function criteriaOf(body: string, acceptance: string | null = null): { outcome: string; criteria: string[] } {
  const items = (text: string) =>
    text
      .split("\n")
      .map((l) => /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(l)?.[1]?.trim())
      .filter((x): x is string => !!x && x.length > 3);
  const firstPara = (text: string) => text.split(/\n\s*\n/).map((p) => p.trim()).find((p) => p && !/^#|^(acceptance|ac)\b/i.test(p))?.replace(/\s+/g, " ").slice(0, 400) ?? "";
  if (acceptance?.trim()) {
    const its = items(acceptance);
    return { outcome: firstPara(body), criteria: its.length ? its : acceptance.split("\n").map((l) => l.trim()).filter((l) => l.length > 3) };
  }
  const head = /^\s*(?:#{1,6}\s*|\*\*|__)?(?:acceptance criteria|acceptance|definition of done|ac)\b[^\n]*$/im.exec(body);
  if (head) {
    const after = body.slice(head.index + head[0].length);
    const end = /^\s*(?:#{1,6}\s+|\*\*[^*]+\*\*\s*$)/m.exec(after);
    const section = end ? after.slice(0, end.index) : after;
    const its = items(section);
    if (its.length) return { outcome: firstPara(body.slice(0, head.index)) || firstPara(body), criteria: its };
  }
  const checks = body.split("\n").map((l) => /^\s*[-*+]\s+\[[ xX]\]\s+(.+)$/.exec(l)?.[1]?.trim()).filter((x): x is string => !!x);
  if (checks.length) return { outcome: firstPara(body), criteria: checks };
  // Gherkin: each Given … Then … run is one criterion
  const lines = body.split("\n").map((l) => l.trim());
  const scen: string[] = [];
  let cur: string[] = [];
  for (const l of lines) {
    if (/^(given|when|then|and|but)\b/i.test(l)) {
      if (/^given\b/i.test(l) && cur.some((x) => /^then\b/i.test(x))) {
        scen.push(cur.join(" "));
        cur = [];
      }
      cur.push(l);
    } else if (/^scenario\b/i.test(l) && cur.length) {
      scen.push(cur.join(" "));
      cur = [];
    }
  }
  if (cur.length) scen.push(cur.join(" "));
  return { outcome: firstPara(body), criteria: scen };
}

// ---------------------------------------------------------------- connectors

async function github(src: SourceConfig, repo: string, env: Env, f: Fetch): Promise<Ticket[]> {
  const gh = src.repo ? { owner: src.repo.split("/")[0], name: src.repo.split("/")[1] } : githubRepo(repo);
  if (!gh) throw new UserError('no GitHub repo: set "repo": "owner/name"');
  const q = new URLSearchParams({ state: src.state ?? "open", per_page: String(Math.min(src.limit ?? 100, 100)) });
  if (src.labels?.length) q.set("labels", src.labels.join(","));
  const path = `/repos/${gh.owner}/${gh.name}/issues?${q}`;
  let data: any[];
  if (env.GITHUB_TOKEN) data = await getJson(f, `${env.GITHUB_API_URL ?? "https://api.github.com"}${path}`, { headers: { authorization: `Bearer ${env.GITHUB_TOKEN}` } });
  else {
    try {
      data = JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "pipe"] }));
    } catch {
      throw new UserError("set GITHUB_TOKEN or log in with `gh auth login`");
    }
  }
  const skip = new Set((src.excludeLabels ?? []).map((l) => l.toLowerCase()));
  return data
    .filter((i) => !i.pull_request && !(i.labels ?? []).some((l: any) => skip.has(String(l.name).toLowerCase())))
    .map((i) => ({ source: "github" as const, key: `#${i.number}`, url: i.html_url, title: i.title, body: i.body ?? "", status: i.state, kind: (i.labels ?? []).map((l: any) => l.name).join(", ") || "issue", epic: i.milestone?.title ?? null, acceptance: null, id: String(i.number) }));
}

async function gitlab(src: SourceConfig, _repo: string, env: Env, f: Fetch): Promise<Ticket[]> {
  need(env, "GITLAB_TOKEN");
  if (!src.project) throw new UserError('gitlab: set "project": "group/name"');
  const base = (env.GITLAB_URL ?? "https://gitlab.com").replace(/\/$/, "");
  const q = new URLSearchParams({ state: src.state === "all" ? "all" : "opened", per_page: String(Math.min(src.limit ?? 100, 100)) });
  if (src.labels?.length) q.set("labels", src.labels.join(","));
  const data = await getJson(f, `${base}/api/v4/projects/${encodeURIComponent(src.project)}/issues?${q}`, { headers: { "private-token": env.GITLAB_TOKEN! } });
  return data.map((i: any) => ({ source: "gitlab" as const, key: `${src.project}#${i.iid}`, url: i.web_url, title: i.title, body: i.description ?? "", status: i.state, kind: (i.labels ?? []).join(", ") || "issue", epic: i.epic?.title ?? i.milestone?.title ?? null, acceptance: null, id: String(i.iid) }));
}

async function jira(src: SourceConfig, _repo: string, env: Env, f: Fetch): Promise<Ticket[]> {
  need(env, "JIRA_URL", "JIRA_EMAIL", "JIRA_API_TOKEN");
  if (!src.jql) throw new UserError('jira: set "jql", e.g. "project = PAY AND issuetype in (Story, Epic)"');
  const base = env.JIRA_URL!.replace(/\/$/, "");
  const fields = ["summary", "description", "status", "issuetype", "parent", ...(src.acceptanceField ? [src.acceptanceField] : [])];
  const data = await getJson(f, `${base}/rest/api/3/search/jql`, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${env.JIRA_EMAIL}:${env.JIRA_API_TOKEN}`).toString("base64")}`, "content-type": "application/json" },
    body: JSON.stringify({ jql: src.jql, fields, maxResults: Math.min(src.limit ?? 100, 100) }),
  });
  return (data.issues ?? []).map((i: any) => {
    const fl = i.fields ?? {};
    const ac = src.acceptanceField ? fl[src.acceptanceField] : null;
    return {
      source: "jira" as const,
      key: i.key,
      url: `${base}/browse/${i.key}`,
      title: fl.summary ?? i.key,
      body: typeof fl.description === "string" ? fl.description : adfText(fl.description),
      status: fl.status?.name ?? "",
      kind: fl.issuetype?.name ?? "issue",
      epic: fl.parent ? `${fl.parent.key} ${fl.parent.fields?.summary ?? ""}`.trim() : null,
      acceptance: ac ? (typeof ac === "string" ? ac : adfText(ac)) : null,
      id: i.key,
      raw: { description: fl.description ?? null, acceptance: ac ?? null },
    };
  });
}

async function linear(src: SourceConfig, _repo: string, env: Env, f: Fetch): Promise<Ticket[]> {
  need(env, "LINEAR_API_KEY");
  const filter = src.team ? `(filter: { team: { key: { eq: ${JSON.stringify(src.team)} } } }, first: ${Math.min(src.limit ?? 100, 100)})` : `(first: ${Math.min(src.limit ?? 100, 100)})`;
  const query = `{ issues${filter} { nodes { id identifier title description url state { name } labels { nodes { name } } parent { identifier title } project { name } } } }`;
  const data = await getJson(f, "https://api.linear.app/graphql", { method: "POST", headers: { authorization: env.LINEAR_API_KEY!, "content-type": "application/json" }, body: JSON.stringify({ query }) });
  return (data?.data?.issues?.nodes ?? []).map((i: any) => ({
    source: "linear" as const,
    key: i.identifier,
    url: i.url,
    title: i.title,
    body: i.description ?? "",
    status: i.state?.name ?? "",
    kind: (i.labels?.nodes ?? []).map((l: any) => l.name).join(", ") || "issue",
    epic: i.parent ? `${i.parent.identifier} ${i.parent.title}` : (i.project?.name ?? null),
    acceptance: null,
    id: i.id ?? i.identifier,
  }));
}

async function azure(src: SourceConfig, _repo: string, env: Env, f: Fetch): Promise<Ticket[]> {
  env = { ...env, AZURE_DEVOPS_ORG: src.org ?? env.AZURE_DEVOPS_ORG, AZURE_DEVOPS_PROJECT: src.project ?? env.AZURE_DEVOPS_PROJECT };
  need(env, "AZURE_DEVOPS_ORG", "AZURE_DEVOPS_PROJECT", "AZURE_DEVOPS_TOKEN");
  const base = `https://dev.azure.com/${env.AZURE_DEVOPS_ORG}/${encodeURIComponent(env.AZURE_DEVOPS_PROJECT!)}`;
  const auth = { authorization: `Basic ${Buffer.from(`:${env.AZURE_DEVOPS_TOKEN}`).toString("base64")}`, "content-type": "application/json" };
  const where = src.query ?? "[System.WorkItemType] IN ('User Story', 'Feature', 'Product Backlog Item')";
  const ids = ((await getJson(f, `${base}/_apis/wit/wiql?api-version=7.0`, { method: "POST", headers: auth, body: JSON.stringify({ query: `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND ${where}` }) })).workItems ?? [])
    .slice(0, src.limit ?? 100)
    .map((w: any) => w.id);
  if (!ids.length) return [];
  const items = await getJson(f, `${base}/_apis/wit/workitemsbatch?api-version=7.0`, { method: "POST", headers: auth, body: JSON.stringify({ ids, fields: ["System.Title", "System.Description", "System.State", "System.WorkItemType", "Microsoft.VSTS.Common.AcceptanceCriteria", "System.Parent"] }) });
  return (items.value ?? []).map((w: any) => {
    const fl = w.fields ?? {};
    return {
      source: "azure" as const,
      key: `AB#${w.id}`,
      url: `https://dev.azure.com/${env.AZURE_DEVOPS_ORG}/${encodeURIComponent(env.AZURE_DEVOPS_PROJECT!)}/_workitems/edit/${w.id}`,
      title: fl["System.Title"] ?? `#${w.id}`,
      body: htmlText(fl["System.Description"] ?? ""),
      status: fl["System.State"] ?? "",
      kind: fl["System.WorkItemType"] ?? "work item",
      epic: fl["System.Parent"] ? `AB#${fl["System.Parent"]}` : null,
      acceptance: fl["Microsoft.VSTS.Common.AcceptanceCriteria"] ? htmlText(fl["Microsoft.VSTS.Common.AcceptanceCriteria"]) : null,
      id: String(w.id),
    };
  });
}

async function shortcut(src: SourceConfig, _repo: string, env: Env, f: Fetch): Promise<Ticket[]> {
  need(env, "SHORTCUT_API_TOKEN");
  const q = new URLSearchParams({ query: src.query ?? "is:story", page_size: String(Math.min(src.limit ?? 25, 25)) });
  const data = await getJson(f, `https://api.app.shortcut.com/api/v3/search/stories?${q}`, { headers: { "shortcut-token": env.SHORTCUT_API_TOKEN! } });
  return (data.data ?? []).map((s: any) => ({ source: "shortcut" as const, key: `sc-${s.id}`, url: s.app_url, title: s.name, body: s.description ?? "", status: s.workflow_state_id ? String(s.workflow_state_id) : "", kind: s.story_type ?? "story", epic: s.epic_id ? `epic ${s.epic_id}` : null, acceptance: null, id: String(s.id) }));
}

const CONNECTORS: Record<SourceType, (src: SourceConfig, repo: string, env: Env, f: Fetch) => Promise<Ticket[]>> = { github, gitlab, jira, linear, azure, shortcut };

// ---------------------------------------------------------------- config

export function loadSources(repo: string): { sources: SourceConfig[]; app?: string } | null {
  const p = join(repo, SOURCES_FILE);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch (e) {
    throw new UserError(`${SOURCES_FILE} isn't valid JSON: ${(e as Error).message}`);
  }
}
/** A starting config: the repo's GitHub issues labelled as features, and the trackers whose credentials are set. */
export function starterSources(repo: string, env: Env = process.env): { sources: SourceConfig[] } {
  const sources: SourceConfig[] = [];
  if (githubRepo(repo)) sources.push({ type: "github", labels: ["enhancement"], state: "open" });
  if (env.JIRA_URL) sources.push({ type: "jira", jql: "project = KEY AND issuetype in (Story, Epic) AND statusCategory != Done" });
  if (env.LINEAR_API_KEY) sources.push({ type: "linear", team: "KEY" });
  if (env.GITLAB_TOKEN) sources.push({ type: "gitlab", project: "group/name", labels: ["feature"] });
  if (env.AZURE_DEVOPS_TOKEN) sources.push({ type: "azure" });
  if (env.SHORTCUT_API_TOKEN) sources.push({ type: "shortcut", query: "type:feature" });
  return { sources };
}

// ---------------------------------------------------------------- finding the trackers a team uses

export interface FoundSource {
  source: SourceConfig;
  why: string; // how it was found
  ready: boolean; // credentials are there
  need: string | null; // what to set or log in with, when they aren't
}

// words shaped like ticket keys that aren't
const NOT_KEYS = new Set(["UTF", "SHA", "ISO", "RFC", "CVE", "HTTP", "TLS", "SSL", "ES", "IE", "MD", "GPT", "AES", "RSA", "PEP", "ECMA", "WCAG", "V", "X", "MS", "IPV", "CP", "BASE", "UUID", "PR", "TODO", "FIX", "Q", "H", "CWE", "GHSA", "SEC", "WIP", "COVID", "ARM", "AMD", "API", "PS", "S"]);

function gitText(repo: string, args: string[]): string {
  try {
    return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
}
function ghLoggedIn(): boolean {
  try {
    execFileSync("gh", ["auth", "status"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Ticket keys the last 500 commits and the branches mention, by kind: Jira/Linear projects, Azure Boards, Shortcut. */
export function keysInHistory(repo: string): { projects: Map<string, number>; azure: number; shortcut: number } {
  const text = gitText(repo, ["log", "-n", "500", "--format=%s%n%b"]) + "\n" + gitText(repo, ["branch", "-a", "--format=%(refname:short)"]);
  const projects = new Map<string, number>();
  for (const m of text.matchAll(/(?<![A-Za-z0-9#])([A-Z][A-Z0-9]{1,9})-(\d{1,6})(?![A-Za-z0-9])/g)) {
    const k = m[1];
    if (NOT_KEYS.has(k) || /^\d+$/.test(k)) continue;
    projects.set(k, (projects.get(k) ?? 0) + 1);
  }
  for (const [k, n] of projects) if (n < 2) projects.delete(k);
  return { projects, azure: (text.match(/\bAB#\d+/g) ?? []).length, shortcut: (text.match(/\[?\bsc-\d+\]?/gi) ?? []).length };
}

/** The trackers this repo's team uses, from the remote, the keys in history, and the credentials already set. */
export function detectSources(repo: string, env: Env = process.env, opts: { gh?: () => boolean } = {}): FoundSource[] {
  const out: FoundSource[] = [];
  const remote = gitText(repo, ["remote", "get-url", "origin"]).trim();
  const gh = githubRepo(repo);
  if (gh) {
    const ready = !!env.GITHUB_TOKEN || (opts.gh ?? ghLoggedIn)();
    out.push({ source: { type: "github", repo: `${gh.owner}/${gh.name}`, state: "open", excludeLabels: ["question", "duplicate", "invalid", "wontfix", "dependencies"] }, why: `the repo is on GitHub (${gh.owner}/${gh.name})`, ready, need: ready ? null : "`gh auth login`, or GITHUB_TOKEN" });
  }
  const gitlabHost = env.GITLAB_URL ? new URL(env.GITLAB_URL).host : "gitlab.com";
  const gl = new RegExp(`${gitlabHost.replace(/\./g, "\\.")}[:/](.+?)(?:\\.git)?$`).exec(remote);
  if (gl) out.push({ source: { type: "gitlab", project: gl[1], state: "open" }, why: `the repo is on GitLab (${gl[1]})`, ready: !!env.GITLAB_TOKEN, need: env.GITLAB_TOKEN ? null : "GITLAB_TOKEN" });
  const az = /dev\.azure\.com[:/](?:v3\/)?([^/]+)\/([^/]+)\/(?:_git\/)?/.exec(remote) ?? /([^/.]+)\.visualstudio\.com\/([^/]+)\/_git/.exec(remote);
  const keys = keysInHistory(repo);
  if (az || keys.azure || env.AZURE_DEVOPS_TOKEN) {
    const org = az?.[1] ?? env.AZURE_DEVOPS_ORG;
    const project = az ? decodeURIComponent(az[2]) : env.AZURE_DEVOPS_PROJECT;
    const ready = !!(env.AZURE_DEVOPS_TOKEN && org && project);
    out.push({ source: { type: "azure", org, project }, why: az ? `the repo is on Azure DevOps (${org}/${project})` : keys.azure ? `commits mention Azure Boards items (AB#…)` : "AZURE_DEVOPS_TOKEN is set", ready, need: ready ? null : [!env.AZURE_DEVOPS_TOKEN && "AZURE_DEVOPS_TOKEN", !org && "AZURE_DEVOPS_ORG", !project && "AZURE_DEVOPS_PROJECT"].filter(Boolean).join(", ") });
  }
  const proj = [...keys.projects.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => k);
  const jiraReady = !!(env.JIRA_URL && env.JIRA_EMAIL && env.JIRA_API_TOKEN);
  if (proj.length) {
    const named = proj.map((k) => `${k}-…`).join(", ");
    if (jiraReady) out.push({ source: { type: "jira", project: proj[0], jql: `project in (${proj.join(", ")}) AND statusCategory != Done ORDER BY updated DESC` }, why: `commits mention ${named}`, ready: true, need: null });
    if (env.LINEAR_API_KEY) for (const k of proj) out.push({ source: { type: "linear", team: k }, why: `commits mention ${k}-…`, ready: true, need: null });
    if (!jiraReady && !env.LINEAR_API_KEY) out.push({ source: { type: "jira", project: proj[0], jql: `project in (${proj.join(", ")}) AND statusCategory != Done ORDER BY updated DESC` }, why: `commits mention ${named} (Jira or Linear)`, ready: false, need: "JIRA_URL, JIRA_EMAIL and JIRA_API_TOKEN for Jira, or LINEAR_API_KEY for Linear" });
  } else {
    if (jiraReady) out.push({ source: { type: "jira", jql: "statusCategory != Done AND updated >= -90d ORDER BY updated DESC" }, why: "Jira credentials are set", ready: true, need: null });
    if (env.LINEAR_API_KEY) out.push({ source: { type: "linear" }, why: "LINEAR_API_KEY is set", ready: true, need: null });
  }
  if (keys.shortcut || env.SHORTCUT_API_TOKEN) out.push({ source: { type: "shortcut", query: "!is:done" }, why: keys.shortcut ? "commits mention Shortcut stories (sc-…)" : "SHORTCUT_API_TOKEN is set", ready: !!env.SHORTCUT_API_TOKEN, need: env.SHORTCUT_API_TOKEN ? null : "SHORTCUT_API_TOKEN" });
  return out;
}

export function renderFound(found: FoundSource[]): string {
  if (!found.length) return "No tracker found: no GitHub, GitLab or Azure remote, no ticket keys in commits, no tracker credentials set.";
  return found.map((d) => `${d.ready ? "✓" : "·"} ${d.source.type.padEnd(9)} ${d.why}${d.ready ? "" : `; to read and write it, set ${d.need}`}`).join("\n");
}

// ---------------------------------------------------------------- import and re-sync

/**
 * Flows that commits naming this ticket built: the lines those commits still own (by blame) inside each flow's
 * own code - its handler, or a command's own case block, never all of a long function that holds every command -
 * ranked by how many there are; flows with a small share of the top count are left out.
 */
export function flowsFromHistory(repo: string, db: DB, key: string): string[] {
  const keys = [key, key.replace(/^.*#/, "#")];
  const shas = new Set((db.prepare(`SELECT DISTINCT sha FROM change_tickets WHERE key IN (${keys.map(() => "?").join(",")})`).all(...keys) as { sha: string }[]).map((r) => r.sha));
  if (!shas.size) return [];
  const blameOf = db.prepare("SELECT blame FROM file_cache WHERE path = ?");
  const owned = new Map<string, Set<number>>(); // path → lines the ticket's commits still own
  const linesOf = (path: string) => {
    if (!owned.has(path)) {
      const row = blameOf.get(path) as { blame: string } | undefined;
      const set = new Set<number>();
      if (row?.blame) {
        const b = JSON.parse(row.blame) as { shas: string[]; lines: number[] };
        b.lines.forEach((i, n) => {
          if (shas.has(b.shas[i])) set.add(n + 1);
        });
      }
      owned.set(path, set);
    }
    return owned.get(path)!;
  };
  const fnAt = db.prepare("SELECT start, end FROM functions WHERE path = ? AND start <= ? AND end >= ? ORDER BY end - start LIMIT 1");
  const scored: { name: string; n: number }[] = [];
  for (const f of flowsOfRepo(db)) {
    const e = f.entry;
    // the flow's own code: an inline handler or a command's block, else the handler function (if it's not huge)
    let range: [number, number] | null = e.span;
    if (!range) {
      const fn = fnAt.get(f.path, f.line, f.line) as { start: number; end: number } | undefined;
      range = fn && fn.end - fn.start < 400 ? [fn.start, fn.end] : [f.line, f.line + 40];
    }
    const lines = linesOf(f.path);
    let n = 0;
    for (let l = range[0]; l <= range[1]; l++) if (lines.has(l)) n++;
    if (n) scored.push({ name: f.name, n });
  }
  const top = Math.max(0, ...scored.map((x) => x.n));
  return scored.filter((x) => x.n >= Math.max(2, top * 0.25)).sort((a, b) => b.n - a.n).slice(0, 8).map((x) => x.name);
}

const textHash = (t: Ticket, c: { outcome: string; criteria: string[] }) => createHash("sha1").update(`${t.title}\n${c.outcome}\n${c.criteria.join("\n")}`).digest("hex").slice(0, 12);
/** What a requirement says that's written back to its ticket: its criteria. */
const criteriaHash = (r: Pick<Req, "criteria">) => createHash("sha1").update(r.criteria.map((c) => c.text.trim()).join("\n")).digest("hex").slice(0, 12);

export interface SyncResult {
  source: string;
  ok: boolean;
  note: string;
  created: string[];
  updated: string[]; // pulled from the tracker
  pushed: string[]; // criteria written to the tracker
  conflicts: string[]; // changed on both sides: neither overwritten
  comments: number; // status comments posted or edited
  planned: string[]; // what a dry run would have written
  unchanged: number;
}

const COMMENTS_FILE = join(".codeistory", "tracker-comments.json");
function loadComments(repo: string): Record<string, { id: string | null; hash: string }> {
  try {
    return JSON.parse(readFileSync(join(repo, COMMENTS_FILE), "utf8"));
  } catch {
    return {};
  }
}

/** The status comment for a ticket: what's proved, in the words people use. */
export function statusComment(r: { id: string; title: string; criteria: { id: string; text: string; state: string }[] }): string {
  const n = r.criteria.length;
  const ok = r.criteria.filter((c) => c.state === "verified").length;
  const bad = r.criteria.filter((c) => c.state === "failing").length;
  const head = `**codeistory** · ${r.id} ${r.title}: ${ok} of ${n} criteria proved${bad ? `, ${bad} failing` : ""}.`;
  const lines = r.criteria.map((c) => `- ${c.state === "verified" ? "✓" : c.state === "failing" ? "✗" : "·"} ${c.id} ${c.text}${c.state === "unverified" ? " (not proved yet)" : ""}`);
  return [head, "", ...lines, "", `_Updated ${new Date().toISOString().slice(0, 10)}. This comment is edited in place as proof changes._`].join("\n");
}

/** The sources to sync: codeistory.reqs.json when there is one, else the trackers found for this repo. */
export function sourcesOf(repo: string, env: Env = process.env, opts: { gh?: () => boolean } = {}): { sources: SourceConfig[]; app?: string; found: FoundSource[] } {
  const cfg = loadSources(repo);
  if (cfg?.sources?.length) return { ...cfg, found: [] };
  const found = detectSources(repo, env, opts);
  return { sources: found.filter((d) => d.ready).map((d) => d.source), app: cfg?.app, found };
}

/** Read every source and write or update requirements; write back what changed here. */
export async function syncRequirements(repo: string, db: DB, opts: { env?: Env; fetch?: Fetch; dryRun?: boolean; gh?: () => boolean } = {}): Promise<SyncResult[]> {
  const env = opts.env ?? process.env;
  const cfg = sourcesOf(repo, env, opts);
  if (!cfg.sources.length) throw new UserError(cfg.found.length ? `Found trackers, but can't read them yet:\n${renderFound(cfg.found)}` : `${renderFound([])} Add ${SOURCES_FILE} (cis reqs import --init) to name one.`);
  const f = opts.fetch ?? fetch;
  const { writerFor } = await import("./tracker-write.ts");
  const results: SyncResult[] = [];
  const comments = loadComments(repo);
  // a dry run changes nothing anywhere: not the tickets, not reqs/
  const save = (r: Req) => {
    if (!opts.dryRun) saveReq(repo, r);
  };
  let states: Map<string, { id: string; title: string; criteria: { id: string; text: string; state: string }[] }> | null = null;
  const stateOf = async (id: string) => {
    if (!states) {
      try {
        const { coverage } = await import("./reqs.ts");
        states = new Map(coverage(repo, db).reqs.map((r) => [r.id, r]));
      } catch {
        states = new Map();
      }
    }
    return states.get(id);
  };
  // which commits name which tickets, from git alone: what links imported features to the code that built them
  if (db.prepare("SELECT 1 FROM commits LIMIT 1").get()) await syncTickets(repo, db, { fetch: false });
  for (const src of cfg.sources) {
    const res: SyncResult = { source: src.type, ok: true, note: "", created: [], updated: [], pushed: [], conflicts: [], comments: 0, planned: [], unchanged: 0 };
    const writes = src.write !== false;
    let tickets: Ticket[] = [];
    try {
      tickets = await CONNECTORS[src.type](src, repo, env, f);
    } catch (e) {
      res.ok = false;
      res.note = (e as Error).message;
      results.push(res);
      continue;
    }
    const reqs = loadReqs(repo);
    for (const t of tickets) {
      const parsed = criteriaOf(t.body, t.acceptance);
      const hash = textHash(t, parsed);
      const existing = reqs.find((r) => r.source === `${t.source} ${t.key}`);
      if (existing) {
        const [base, local] = (existing.synced ?? "").split(" ");
        const remoteChanged = base !== hash;
        const sameCriteria = existing.criteria.map((c) => c.text.trim()).join("\n") === parsed.criteria.join("\n");
        // both sides changed to the same thing: settled, nothing to write
        const localChanged = !!local && local !== criteriaHash(existing) && !(remoteChanged && sameCriteria);
        if (remoteChanged && localChanged) {
          // both sides moved since the last sync: neither is overwritten; people settle it
          res.conflicts.push(`${existing.id} (${t.key})`);
          continue;
        }
        if (localChanged) {
          const texts = existing.criteria.map((c) => c.text.trim());
          if (!writes) res.unchanged++;
          else if (opts.dryRun) res.planned.push(`${existing.id} → ${t.key}: acceptance criteria (${texts.length})`);
          else {
            try {
              await writerFor(src, env, f).criteria(t, texts);
              existing.synced = `${textHash(t, { outcome: parsed.outcome, criteria: texts })} ${criteriaHash(existing)}`;
              existing.trackerStatus = t.status;
              save(existing);
              res.pushed.push(existing.id);
            } catch (e) {
              res.ok = false;
              res.note = `writing ${t.key}: ${(e as Error).message}`;
            }
          }
          continue;
        }
        if (!remoteChanged && existing.trackerStatus === t.status) {
          if (!local) {
            // files from before two-way sync: remember the criteria as they are now
            existing.synced = `${hash} ${criteriaHash(existing)}`;
            save(existing);
          }
          res.unchanged++;
          continue;
        }
        if (remoteChanged) {
          const sameWords = existing.title === t.title && existing.criteria.map((c) => c.text.trim()).join("\n") === parsed.criteria.join("\n");
          existing.title = t.title;
          existing.outcome = parsed.outcome || t.title;
          // keep each criterion's links when its words are the same
          existing.criteria = parsed.criteria.map((text, i): Criterion => {
            const same = existing.criteria.find((c) => c.text === text);
            return same ? { ...same, id: `A${i + 1}` } : { id: `A${i + 1}`, text, verify: "test", at: [], tests: [] };
          });
          // what people agreed to changed in the tracker: the code must follow, and they confirm again
          if (!sameWords) {
            if (existing.status === "confirmed") existing.status = "changed";
            existing.notes = `${existing.notes ? existing.notes + "\n\n" : ""}Updated from ${t.key} on ${new Date().toISOString().slice(0, 10)}.`;
          }
        }
        existing.synced = `${hash} ${criteriaHash(existing)}`;
        existing.trackerStatus = t.status;
        existing.epic = t.epic;
        save(existing);
        res.updated.push(existing.id);
        continue;
      }
      const r: Req = {
        id: nextId(reqs),
        title: t.title.slice(0, 120),
        status: "proposed",
        app: cfg.app ?? null,
        flows: flowsFromHistory(repo, db, t.key),
        metric: null,
        confirmed: null,
        outcome: parsed.outcome || t.title,
        why: "",
        notes: parsed.criteria.length ? "" : "The ticket has no acceptance criteria: write them here or in the ticket, or let /codeistory:reqs propose them.",
        criteria: parsed.criteria.map((text, i) => ({ id: `A${i + 1}`, text, verify: "test", at: [], tests: [] })),
        path: "",
        source: `${t.source} ${t.key}`,
        url: t.url,
        trackerStatus: t.status,
        epic: t.epic,
        synced: "",
      };
      r.synced = `${hash} ${criteriaHash(r)}`;
      r.path = pathFor(r);
      save(r);
      reqs.push(r);
      res.created.push(r.id);
    }
    // one status comment per linked ticket, edited in place; the first sync only remembers where proof stands
    if (writes && src.comment !== false) {
      for (const t of tickets) {
        const r = loadReqs(repo).find((x) => x.source === `${t.source} ${t.key}`);
        const st = r && r.criteria.length ? await stateOf(r.id) : null;
        if (!r || !st) continue;
        const text = statusComment(st);
        const h = createHash("sha1").update(text.replace(/_Updated .*$/m, "")).digest("hex").slice(0, 12);
        const k = `${t.source} ${t.key}`;
        const prev = comments[k];
        if (!prev) {
          comments[k] = { id: null, hash: h };
          continue;
        }
        if (prev.hash === h) continue;
        if (opts.dryRun) {
          res.planned.push(`${r.id} → ${t.key}: status comment`);
          continue;
        }
        try {
          comments[k] = { id: await writerFor(src, env, f).comment(t, text, prev.id), hash: h };
          res.comments++;
        } catch (e) {
          res.ok = false;
          res.note = `commenting on ${t.key}: ${(e as Error).message}`;
        }
      }
    }
    if (!res.note) res.note = `${tickets.length} ticket${tickets.length === 1 ? "" : "s"}`;
    results.push(res);
  }
  mkdirSync(join(repo, ".codeistory"), { recursive: true });
  if (!opts.dryRun) writeFileSync(join(repo, COMMENTS_FILE), JSON.stringify(comments, null, 1));
  writeFileSync(join(repo, SYNC_FILE), JSON.stringify({ at: new Date().toISOString(), results }, null, 1));
  return results;
}

/** A ticket for a requirement written here, in the first source that can take it (or the one named). */
export async function pushRequirement(repo: string, id: string, opts: { to?: string; env?: Env; fetch?: Fetch; gh?: () => boolean } = {}): Promise<Req> {
  const env = opts.env ?? process.env;
  const r = loadReqs(repo).find((x) => x.id === id);
  if (!r) throw new UserError(`no requirement ${id}`);
  if (r.source) throw new UserError(`${id} is already ${r.source}${r.url ? ` (${r.url})` : ""}`);
  const cfg = sourcesOf(repo, env, opts);
  const src = cfg.sources.filter((s) => s.write !== false).find((s) => !opts.to || s.type === opts.to);
  if (!src) throw new UserError(opts.to ? `no ${opts.to} tracker to write to:\n${renderFound(cfg.found)}` : `no tracker to write to:\n${renderFound(cfg.found)}`);
  const { writerFor } = await import("./tracker-write.ts");
  const texts = r.criteria.map((c) => c.text.trim());
  const t = await writerFor(src, env, opts.fetch ?? fetch).create(r.title, r.outcome, texts);
  r.source = `${src.type} ${t.key}`;
  r.url = t.url;
  // what was written is what the next sync will read back
  r.synced = `${textHash({ title: r.title } as Ticket, { outcome: r.outcome, criteria: texts })} ${criteriaHash(r)}`;
  saveReq(repo, r);
  return r;
}

export function lastSync(repo: string): { at: string; results: SyncResult[] } | null {
  try {
    return JSON.parse(readFileSync(join(repo, SYNC_FILE), "utf8"));
  } catch {
    return null;
  }
}

export function renderSync(rs: SyncResult[], dryRun = false): string {
  const out: string[] = [];
  if (dryRun) out.push("Dry run: nothing was written, here or in the trackers.");
  for (const r of rs) {
    const parts = [`${r.created.length} ${dryRun ? "would be new" : "new"}${r.created.length ? ` (${r.created.join(", ")})` : ""}`, `${r.updated.length} updated from the tracker`];
    if (r.pushed.length) parts.push(`${r.pushed.length} written back (${r.pushed.join(", ")})`);
    if (r.comments) parts.push(`${r.comments} status comment${r.comments === 1 ? "" : "s"}`);
    parts.push(`${r.unchanged} unchanged`);
    out.push(`${r.ok ? "✓" : "✗"} ${r.source.padEnd(9)} ${r.ok ? r.note : `${r.note}. Before that:`} ${parts.join(", ")}`);
    if (r.conflicts.length) out.push(`  changed here and in the tracker, so neither was overwritten: ${r.conflicts.join(", ")}. Edit one side to match the other, then sync.`);
    if (r.planned.length) out.push(`  would write: ${r.planned.join("; ")}`);
  }
  return out.join("\n");
}
