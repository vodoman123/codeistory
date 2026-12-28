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
 * Sync goes both ways, field by field. Each requirement remembers its title, outcome and criteria as they were on
 * each side at the last sync (`synced: <ticket's three> <this side's three>`). What changed in the ticket is pulled;
 * criteria that changed here (an answered question, an edit in the page) are pushed to the ticket (tracker-write.ts),
 * which is read again just before; a title or outcome changed here is reported, never written; a field changed on
 * both sides is a conflict, and neither side is overwritten. A linked ticket the source's query no longer returns
 * (closed, relabelled) is read on its own, so its status doesn't go stale. Each linked ticket also gets one status
 * comment, edited in place when what's proved changes. "write": false on a source, or --dry-run, keeps it read-only.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { flowsOfRepo, loadReqs, nextId, pathFor, saveReq, type Criterion, type Req } from "./reqs.ts";
import { UserError, type DB } from "./store.ts";
import { githubRepo, syncTickets } from "./tickets.ts";
import { loadWorkTickets, saveWorkTicket, type WorkTicket } from "./todo-tickets.ts";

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
  raw?: any; // the tracker's own form of the text, for writing back without losing formatting
}

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;
const need = (env: Env, ...names: string[]) => {
  const miss = names.filter((n) => !env[n]);
  if (miss.length) throw new UserError(`set ${miss.join(", ")} to read from it`);
};
/** The tracker asked for a longer wait than is worth sitting through: stop, and say so. */
export class RateLimited extends Error {}
export class NotFound extends Error {}

/** A request that waits when the tracker says to (429, or GitHub's 403 with nothing left), twice at most. */
export async function request(f: Fetch, url: string, init: RequestInit = {}): Promise<Response> {
  for (let tries = 0; ; tries++) {
    const res = await f(url, init);
    const after = res.headers.get("retry-after");
    if (res.status !== 429 && !(res.status === 403 && (after !== null || res.headers.get("x-ratelimit-remaining") === "0"))) return res;
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    const n = after === null ? NaN : Number(after);
    const wait = Number.isFinite(n) ? n : after && !Number.isNaN(Date.parse(after)) ? (Date.parse(after) - Date.now()) / 1000 : reset > 1e9 ? reset - Date.now() / 1000 : 5;
    if (tries >= 2 || wait > 30) throw new RateLimited(`${new URL(url).host} asked to slow down${wait > 30 ? ` for ${Math.ceil(wait / 60)} min` : ""}: sync again later`);
    await new Promise((ok) => setTimeout(ok, Math.max(0, wait) * 1000));
  }
}
async function getJson(f: Fetch, url: string, init: RequestInit = {}): Promise<any> {
  const res = await request(f, url, { ...init, headers: { accept: "application/json", ...(init.headers as any) } });
  if (res.status === 404 || res.status === 410) throw new NotFound(`${res.status} from ${new URL(url).host}`);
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
 * The list items of a text that are read as criteria, with the lines each one takes (an indented line under an
 * item belongs to it). Writing replaces exactly these lines, so nothing that wasn't read is ever removed.
 */
export function listItems(text: string, checksOnly = false): { text: string; from: number; to: number; box: string | null }[] {
  const out: { text: string; from: number; to: number; box: string | null }[] = [];
  let open = false;
  text.split("\n").forEach((raw, i) => {
    const l = raw.replace(/\r$/, "");
    const m = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(\S.*)$/.exec(l);
    if (m) {
      open = (!checksOnly || m[1] !== undefined) && m[2].trim().length > (checksOnly ? 0 : 3);
      if (open) out.push({ text: m[2].trim(), from: i, to: i, box: m[1] ?? null });
    } else if (open && /^\s+\S/.test(l)) {
      const last = out[out.length - 1];
      last.text += ` ${l.trim()}`;
      last.to = i;
    } else open = false;
  });
  return out;
}

/**
 * Acceptance criteria in a ticket: its acceptance field; else the list under an "Acceptance criteria" heading;
 * else its checklist; else its Given/When/Then scenarios (one criterion each). The outcome is the text before
 * them.
 */
export function criteriaOf(body: string, acceptance: string | null = null): { outcome: string; criteria: string[] } {
  const items = (text: string) => listItems(text).map((x) => x.text);
  const firstPara = (text: string) => text.split(/\n\s*\n/).map((p) => p.trim()).find((p) => p && !/^#|^(acceptance|ac)\b/i.test(p))?.replace(/\s+/g, " ") ?? "";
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
  const checks = listItems(body, true).map((x) => x.text);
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

/** Reads one source. `more`: the source has tickets past its limit. `get` reads one linked ticket by its key. */
interface Reader {
  list(): Promise<{ tickets: Ticket[]; more: boolean }>;
  get(key: string): Promise<Ticket>;
}
type MakeReader = (src: SourceConfig, repo: string, env: Env, f: Fetch) => Reader;
const DEFAULT_LIMIT = 500;

/** Pages until the source ends or the limit is reached. `next` is what the following page needs, null at the end. */
async function pages<C>(limit: number, first: C, page: (cursor: C) => Promise<{ tickets: Ticket[]; next: C | null }>): Promise<{ tickets: Ticket[]; more: boolean }> {
  const tickets: Ticket[] = [];
  for (let cursor: C | null = first, n = 0; cursor !== null; n++) {
    const p: { tickets: Ticket[]; next: C | null } = await page(cursor);
    tickets.push(...p.tickets);
    if (tickets.length >= limit || n >= 99) return { tickets: tickets.slice(0, limit), more: tickets.length > limit || p.next !== null };
    cursor = p.next;
  }
  return { tickets, more: false };
}
const limitOf = (src: SourceConfig) => Math.max(1, src.limit ?? DEFAULT_LIMIT);

const github: MakeReader = (src, repo, env, f) => {
  const gh = src.repo ? { owner: src.repo.split("/")[0], name: src.repo.split("/")[1] } : githubRepo(repo);
  if (!gh) throw new UserError('no GitHub repo: set "repo": "owner/name"');
  const base = `/repos/${gh.owner}/${gh.name}/issues`;
  const api = async (path: string): Promise<any> => {
    if (env.GITHUB_TOKEN) return getJson(f, `${env.GITHUB_API_URL ?? "https://api.github.com"}${path}`, { headers: { authorization: `Bearer ${env.GITHUB_TOKEN}` } });
    try {
      return JSON.parse(execFileSync("gh", ["api", path], { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "pipe"] }));
    } catch (e) {
      const why = String((e as any).stderr ?? "");
      if (/HTTP (404|410)/.test(why)) throw new NotFound("not found on GitHub");
      if (/rate limit/i.test(why)) throw new RateLimited("GitHub asked to slow down: sync again later");
      if (/HTTP \d+/.test(why)) throw new Error(`gh api: ${why.trim().slice(0, 200)}`);
      throw new UserError("set GITHUB_TOKEN or log in with `gh auth login`");
    }
  };
  const ticket = (i: any): Ticket => ({ source: "github", key: `#${i.number}`, url: i.html_url, title: i.title, body: i.body ?? "", status: i.state, kind: (i.labels ?? []).map((l: any) => l.name).join(", ") || "issue", epic: i.milestone?.title ?? null, acceptance: null, id: String(i.number) });
  const skip = new Set((src.excludeLabels ?? []).map((l) => l.toLowerCase()));
  return {
    list: () =>
      pages(limitOf(src), 1, async (page) => {
        const q = new URLSearchParams({ state: src.state ?? "open", per_page: "100", page: String(page) });
        if (src.labels?.length) q.set("labels", src.labels.join(","));
        const data: any[] = await api(`${base}?${q}`);
        const tickets = data.filter((i) => !i.pull_request && !(i.labels ?? []).some((l: any) => skip.has(String(l.name).toLowerCase()))).map(ticket);
        return { tickets, next: data.length < 100 ? null : page + 1 };
      }),
    get: async (key) => ticket(await api(`${base}/${key.replace(/^#/, "")}`)),
  };
};

const gitlab: MakeReader = (src, _repo, env, f) => {
  need(env, "GITLAB_TOKEN");
  if (!src.project) throw new UserError('gitlab: set "project": "group/name"');
  const base = `${(env.GITLAB_URL ?? "https://gitlab.com").replace(/\/$/, "")}/api/v4/projects/${encodeURIComponent(src.project)}/issues`;
  const init = { headers: { "private-token": env.GITLAB_TOKEN! } };
  const ticket = (i: any): Ticket => ({ source: "gitlab", key: `${src.project}#${i.iid}`, url: i.web_url, title: i.title, body: i.description ?? "", status: i.state, kind: (i.labels ?? []).join(", ") || "issue", epic: i.epic?.title ?? i.milestone?.title ?? null, acceptance: null, id: String(i.iid) });
  return {
    list: () =>
      pages(limitOf(src), 1, async (page) => {
        const q = new URLSearchParams({ per_page: "100", page: String(page) });
        if (src.state !== "all") q.set("state", "opened");
        if (src.labels?.length) q.set("labels", src.labels.join(","));
        const data: any[] = await getJson(f, `${base}?${q}`, init);
        return { tickets: data.map(ticket), next: data.length < 100 ? null : page + 1 };
      }),
    get: async (key) => ticket(await getJson(f, `${base}/${key.split("#").pop()}`, init)),
  };
};

const jira: MakeReader = (src, _repo, env, f) => {
  need(env, "JIRA_URL", "JIRA_EMAIL", "JIRA_API_TOKEN");
  const base = env.JIRA_URL!.replace(/\/$/, "");
  const fields = ["summary", "description", "status", "issuetype", "parent", ...(src.acceptanceField ? [src.acceptanceField] : [])];
  const headers = { authorization: `Basic ${Buffer.from(`${env.JIRA_EMAIL}:${env.JIRA_API_TOKEN}`).toString("base64")}`, "content-type": "application/json" };
  const ticket = (i: any): Ticket => {
    const fl = i.fields ?? {};
    const ac = src.acceptanceField ? fl[src.acceptanceField] : null;
    return {
      source: "jira",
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
  };
  return {
    list: () => {
      if (!src.jql) throw new UserError('jira: set "jql", e.g. "project = PAY AND issuetype in (Story, Epic)"');
      return pages(limitOf(src), "", async (token) => {
        const data = await getJson(f, `${base}/rest/api/3/search/jql`, { method: "POST", headers, body: JSON.stringify({ jql: src.jql, fields, maxResults: 100, ...(token ? { nextPageToken: token } : {}) }) });
        return { tickets: (data.issues ?? []).map(ticket), next: data.nextPageToken || null };
      });
    },
    get: async (key) => ticket(await getJson(f, `${base}/rest/api/3/issue/${encodeURIComponent(key)}?fields=${fields.join(",")}`, { headers })),
  };
};

const linear: MakeReader = (src, _repo, env, f) => {
  need(env, "LINEAR_API_KEY");
  const node = "id identifier title description url state { name } labels { nodes { name } } parent { identifier title } project { name }";
  const gql = async (query: string) => {
    const r = await getJson(f, "https://api.linear.app/graphql", { method: "POST", headers: { authorization: env.LINEAR_API_KEY!, "content-type": "application/json" }, body: JSON.stringify({ query }) });
    if (r?.errors?.length) throw /not found/i.test(r.errors[0].message) ? new NotFound(r.errors[0].message) : new Error(`Linear: ${r.errors[0].message}`);
    return r?.data;
  };
  const ticket = (i: any): Ticket => ({
    source: "linear",
    key: i.identifier,
    url: i.url,
    title: i.title,
    body: i.description ?? "",
    status: i.state?.name ?? "",
    kind: (i.labels?.nodes ?? []).map((l: any) => l.name).join(", ") || "issue",
    epic: i.parent ? `${i.parent.identifier} ${i.parent.title}` : (i.project?.name ?? null),
    acceptance: null,
    id: i.id ?? i.identifier,
  });
  return {
    list: () =>
      pages(limitOf(src), "", async (after) => {
        const args = [...(src.team ? [`filter: { team: { key: { eq: ${JSON.stringify(src.team)} } } }`] : []), "first: 100", ...(after ? [`after: ${JSON.stringify(after)}`] : [])].join(", ");
        const d = (await gql(`{ issues(${args}) { nodes { ${node} } pageInfo { hasNextPage endCursor } } }`))?.issues;
        return { tickets: (d?.nodes ?? []).map(ticket), next: d?.pageInfo?.hasNextPage ? d.pageInfo.endCursor : null };
      }),
    get: async (key) => {
      const i = (await gql(`{ issue(id: ${JSON.stringify(key)}) { ${node} } }`))?.issue;
      if (!i) throw new NotFound(`no ${key} in Linear`);
      return ticket(i);
    },
  };
};

const azure: MakeReader = (src, _repo, e, f) => {
  const env: Env = { ...e, AZURE_DEVOPS_ORG: src.org ?? e.AZURE_DEVOPS_ORG, AZURE_DEVOPS_PROJECT: src.project ?? e.AZURE_DEVOPS_PROJECT };
  need(env, "AZURE_DEVOPS_ORG", "AZURE_DEVOPS_PROJECT", "AZURE_DEVOPS_TOKEN");
  const base = `https://dev.azure.com/${env.AZURE_DEVOPS_ORG}/${encodeURIComponent(env.AZURE_DEVOPS_PROJECT!)}`;
  const headers = { authorization: `Basic ${Buffer.from(`:${env.AZURE_DEVOPS_TOKEN}`).toString("base64")}`, "content-type": "application/json" };
  const AC = "Microsoft.VSTS.Common.AcceptanceCriteria";
  const ticket = (w: any): Ticket => {
    const fl = w.fields ?? {};
    return {
      source: "azure",
      key: `AB#${w.id}`,
      url: `${base}/_workitems/edit/${w.id}`,
      title: fl["System.Title"] ?? `#${w.id}`,
      body: htmlText(fl["System.Description"] ?? ""),
      status: fl["System.State"] ?? "",
      kind: fl["System.WorkItemType"] ?? "work item",
      epic: fl["System.Parent"] ? `AB#${fl["System.Parent"]}` : null,
      acceptance: fl[AC] ? htmlText(fl[AC]) : null,
      id: String(w.id),
      raw: { acceptance: fl[AC] ?? null },
    };
  };
  return {
    list: async () => {
      const where = src.query ?? "[System.WorkItemType] IN ('User Story', 'Feature', 'Product Backlog Item')";
      const all: number[] = ((await getJson(f, `${base}/_apis/wit/wiql?api-version=7.0`, { method: "POST", headers, body: JSON.stringify({ query: `SELECT [System.Id] FROM WorkItems WHERE [System.TeamProject] = @project AND ${where}` }) })).workItems ?? []).map((w: any) => w.id);
      const ids = all.slice(0, limitOf(src));
      const tickets: Ticket[] = [];
      for (let i = 0; i < ids.length; i += 200) {
        const items = await getJson(f, `${base}/_apis/wit/workitemsbatch?api-version=7.0`, { method: "POST", headers, body: JSON.stringify({ ids: ids.slice(i, i + 200), fields: ["System.Title", "System.Description", "System.State", "System.WorkItemType", AC, "System.Parent"] }) });
        tickets.push(...(items.value ?? []).map(ticket));
      }
      return { tickets, more: all.length > ids.length };
    },
    get: async (key) => ticket(await getJson(f, `${base}/_apis/wit/workitems/${key.replace(/^AB#/, "")}?api-version=7.0`, { headers })),
  };
};

const shortcut: MakeReader = (src, _repo, env, f) => {
  need(env, "SHORTCUT_API_TOKEN");
  const host = "https://api.app.shortcut.com";
  const init = { headers: { "shortcut-token": env.SHORTCUT_API_TOKEN! } };
  const ticket = (s: any): Ticket => ({ source: "shortcut", key: `sc-${s.id}`, url: s.app_url, title: s.name, body: s.description ?? "", status: s.workflow_state_id ? String(s.workflow_state_id) : "", kind: s.story_type ?? "story", epic: s.epic_id ? `epic ${s.epic_id}` : null, acceptance: null, id: String(s.id) });
  return {
    list: () =>
      pages(limitOf(src), `/api/v3/search/stories?${new URLSearchParams({ query: src.query ?? "is:story", page_size: "25" })}`, async (path) => {
        const data = await getJson(f, `${host}${path}`, init);
        return { tickets: (data.data ?? []).map(ticket), next: typeof data.next === "string" && data.next.startsWith("/api/") ? data.next : null };
      }),
    get: async (key) => ticket(await getJson(f, `${host}/api/v3/stories/${key.replace(/^sc-/, "")}`, init)),
  };
};

const READERS: Record<SourceType, MakeReader> = { github, gitlab, jira, linear, azure, shortcut };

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

const sha = (s: string) => createHash("sha1").update(s).digest("hex");
const flat = (s: string) => s.replace(/\s+/g, " ").trim();
const FIELDS = ["title", "outcome", "criteria"] as const;
type Words = Record<(typeof FIELDS)[number], string>;
/** The three things a ticket and its requirement both say, comparable. */
const words = (title: string, outcome: string, criteria: string[]): Words => ({ title: flat(title), outcome: flat(outcome), criteria: criteria.map(flat).join("\n") });
const wordsOfReq = (r: Req): Words => words(r.title, r.outcome, r.criteria.map((c) => c.text));
const wordsOfTicket = (t: Ticket, p = criteriaOf(t.body, t.acceptance)): Words => words(t.title, p.outcome || t.title, p.criteria);
const mark = (w: Words) => FIELDS.map((k) => sha(w[k]).slice(0, 10)).join(".");
const marks = (s: string): Words | null => {
  const [title, outcome, criteria] = s.split(".");
  return criteria ? { title, outcome, criteria } : null;
};

/**
 * Which fields changed on which side since the last sync. A field that says the same on both sides is settled.
 * Files synced before fields were kept apart have one hash for the whole ticket and one for the criteria here.
 */
function sidesChanged(existing: Req, t: Ticket, parsed: { outcome: string; criteria: string[] }) {
  const there = wordsOfTicket(t, parsed);
  const here = wordsOfReq(existing);
  const [a, b] = (existing.synced ?? "").split(" ");
  const was = { there: marks(a ?? ""), here: marks(b ?? "") };
  const now = { there: marks(mark(there))!, here: marks(mark(here))! };
  const oldTicket = !was.there && a !== sha(`${t.title}\n${parsed.outcome.slice(0, 400)}\n${parsed.criteria.join("\n")}`).slice(0, 12);
  const oldHere = !was.here && !!b && b !== sha(existing.criteria.map((c) => c.text.trim()).join("\n")).slice(0, 12);
  const out = { there: [] as (keyof Words)[], here: [] as (keyof Words)[], old: !was.there };
  for (const k of FIELDS) {
    if (here[k] === there[k]) continue;
    if (was.there && was.here) {
      if (was.there[k] !== now.there[k]) out.there.push(k);
      if (was.here[k] !== now.here[k]) out.here.push(k);
    } else if (k === "criteria") {
      if (oldTicket) out.there.push(k);
      if (oldHere) out.here.push(k);
      if (!oldTicket && !oldHere) out.there.push(k); // the ticket reads differently now (an item's second line)
    } else if (oldTicket || there[k].startsWith(here[k])) out.there.push(k);
    else out.here.push(k);
  }
  return out;
}

export interface SyncResult {
  source: string;
  ok: boolean;
  note: string;
  created: string[];
  updated: string[]; // pulled from the tracker
  pushed: string[]; // criteria written to the tracker
  conflicts: string[]; // changed on both sides: neither overwritten
  differs: string[]; // title or outcome changed here: the ticket still says the old one
  gone: string[]; // linked tickets that can't be found any more
  comments: number; // status comments posted or edited
  planned: string[]; // what a dry run would have written
  unchanged: number;
}

// a linked ticket in one of these states isn't read again until the source returns it
const CLOSED = /^(closed|done|completed?|cancell?ed|resolved|removed|duplicate|won.?t)/i;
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
  if (cfg?.sources?.length) {
    // the repo's own GitHub when a source doesn't name one: writing needs it too
    const own = githubRepo(repo);
    return { ...cfg, sources: cfg.sources.map((s) => (s.type === "github" && !s.repo && own ? { ...s, repo: `${own.owner}/${own.name}` } : s)), found: [] };
  }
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
  const manyHubs = cfg.sources.filter((s) => s.type === "github").length > 1;
  // "#7" names an issue in one repo: with two GitHub sources, the link says which
  const isFor = (r: Req, t: Ticket) => r.source === `${t.source} ${t.key}` && !(manyHubs && t.source === "github" && r.url && r.url.toLowerCase() !== t.url.toLowerCase());
  const today = new Date().toISOString().slice(0, 10);
  const seen = new Set<string>();
  // tickets made for to-dos: work, not requirements, so they're never imported; only their status is kept
  const work = [...loadWorkTickets(repo).values()];
  const workFor = (t: Ticket) => work.find((w) => w.source === t.source && w.key === t.key && (t.source !== "github" || w.url.toLowerCase() === t.url.toLowerCase()));
  for (const src of cfg.sources) {
    const res: SyncResult = { source: src.type, ok: true, note: "", created: [], updated: [], pushed: [], conflicts: [], differs: [], gone: [], comments: 0, planned: [], unchanged: 0 };
    const writes = src.write !== false;
    let tickets: Ticket[] = [];
    let listed = 0;
    let more = false;
    let left = 0; // linked tickets not looked at this time
    let reader: Reader;
    const reqs = loadReqs(repo);
    try {
      reader = READERS[src.type](src, repo, env, f);
      ({ tickets, more } = await reader.list());
      listed = tickets.length;
      // linked, but not in what the source returned: closed, relabelled, or past the limit
      const linked = reqs.filter((r) => r.source?.startsWith(`${src.type} `) && !tickets.some((t) => isFor(r, t)));
      let asked = 0;
      for (const r of linked) {
        const key = r.source!.slice(src.type.length + 1);
        if (seen.has(`${r.source} ${r.url ?? ""}`) || CLOSED.test(r.trackerStatus ?? "")) continue;
        if (src.type === "github" && manyHubs && !(r.url ?? "").toLowerCase().includes(`/${(src.repo ?? "").toLowerCase()}/`)) continue;
        if (src.type === "gitlab" && !key.startsWith(`${src.project}#`)) continue;
        if (asked++ >= 200) {
          left++;
          continue;
        }
        try {
          tickets.push(await reader.get(key));
        } catch (e) {
          if (!(e instanceof NotFound)) throw e;
          res.gone.push(`${r.id} (${key})`);
        }
      }
      for (const w of work) {
        if (w.source !== src.type || CLOSED.test(w.status) || tickets.some((t) => workFor(t) === w)) continue;
        if (src.type === "github" && !w.url.toLowerCase().includes(`/${(src.repo ?? "").toLowerCase()}/`)) continue;
        if (src.type === "gitlab" && !w.key.startsWith(`${src.project}#`)) continue;
        try {
          tickets.push(await reader.get(w.key));
        } catch (e) {
          if (!(e instanceof NotFound)) throw e;
          res.gone.push(`${w.item} (${w.key})`);
        }
      }
    } catch (e) {
      res.ok = false;
      res.note = (e as Error).message;
      results.push(res);
      continue;
    }
    let stop = false; // the tracker asked for a long wait: no more writes to it this time
    const failed = (what: string, e: unknown) => {
      res.ok = false;
      res.note = `${what}: ${(e as Error).message}`;
      if (e instanceof RateLimited) stop = true;
    };
    for (const t of tickets) {
      if (seen.has(`${t.source} ${t.key} ${t.url}`)) continue; // two sources can return the same ticket
      seen.add(`${t.source} ${t.key} ${t.url}`);
      const own = workFor(t);
      if (own) {
        if (own.status === t.status) res.unchanged++;
        else {
          own.status = t.status;
          if (!opts.dryRun) saveWorkTicket(repo, own);
          res.updated.push(own.item);
        }
        continue;
      }
      const parsed = criteriaOf(t.body, t.acceptance);
      const existing = reqs.find((r) => isFor(r, t));
      if (existing) {
        const was = { status: existing.trackerStatus ?? "", epic: existing.epic ?? null, synced: existing.synced };
        const ch = sidesChanged(existing, t, parsed);
        existing.trackerStatus = t.status;
        existing.epic = t.epic;
        const moved = was.status !== t.status || was.epic !== (t.epic ?? null);
        const both = ch.there.filter((k) => ch.here.includes(k));
        if (both.length) {
          // both sides moved since the last sync: neither is overwritten; people settle it
          res.conflicts.push(`${existing.id} (${t.key}: ${both.join(", ")})`);
          if (moved) save(existing);
          continue;
        }
        const mine = ch.here.filter((k) => k !== "criteria");
        if (mine.length) res.differs.push(`${existing.id} (${t.key}: ${mine.join(", ")})`);
        // what each side said when they last agreed, kept for the fields that still differ
        const old = { there: marks((was.synced ?? "").split(" ")[0] ?? ""), here: marks((was.synced ?? "").split(" ")[1] ?? "") };
        const remember = (ticket: Ticket, open: (keyof Words)[]) => {
          const a = marks(mark(wordsOfTicket(ticket)))!;
          const b = marks(mark(wordsOfReq(existing)))!;
          for (const k of open) {
            a[k] = old.there?.[k] ?? a[k];
            b[k] = old.here?.[k] ?? "-";
          }
          existing.synced = `${FIELDS.map((k) => a[k]).join(".")} ${FIELDS.map((k) => b[k]).join(".")}`;
        };
        if (ch.there.length) {
          const sameWords = !ch.there.some((k) => k !== "outcome");
          const dropped = ch.old ? ch.there.filter((k) => k !== "criteria" && !wordsOfTicket(t, parsed)[k].startsWith(wordsOfReq(existing)[k])).map((k) => `${k}: ${wordsOfReq(existing)[k]}`) : [];
          if (ch.there.includes("title")) existing.title = t.title;
          if (ch.there.includes("outcome")) existing.outcome = parsed.outcome || t.title;
          // keep each criterion's links when its words are the same
          if (ch.there.includes("criteria"))
            existing.criteria = parsed.criteria.map((text, i): Criterion => {
              const same = existing.criteria.find((c) => c.text === text);
              return same ? { ...same, id: `A${i + 1}` } : { id: `A${i + 1}`, text, verify: "test", at: [], tests: [] };
            });
          // what people agreed to changed in the tracker: the code must follow, and they confirm again
          if (!sameWords && existing.status === "confirmed") existing.status = "changed";
          if (!sameWords || dropped.length) existing.notes = `${existing.notes ? existing.notes + "\n\n" : ""}Updated from ${t.key} on ${today}.${dropped.length ? ` Here it said: ${dropped.join("; ")}` : ""}`;
        }
        if (ch.here.includes("criteria")) {
          const texts = existing.criteria.map((c) => flat(c.text));
          if (!writes) res.unchanged++;
          else if (opts.dryRun) res.planned.push(`${existing.id} → ${t.key}: acceptance criteria (${texts.length})`);
          else if (!stop) {
            try {
              // read again just before writing: an edit made since the list was read isn't overwritten
              const fresh = await reader.get(t.key);
              if (wordsOfTicket(fresh).criteria !== wordsOfTicket(t, parsed).criteria) res.conflicts.push(`${existing.id} (${t.key}: criteria)`);
              else {
                await writerFor(src, env, f).criteria(fresh, texts);
                remember({ ...t, body: `${parsed.outcome}\n\nAcceptance criteria\n${texts.map((x) => `- ${x}`).join("\n")}`, acceptance: null }, mine);
                save(existing);
                res.pushed.push(existing.id);
                continue;
              }
            } catch (e) {
              failed(`writing ${t.key}`, e);
            }
          }
          if (ch.there.length) {
            remember(t, [...mine, "criteria"]);
            save(existing);
            res.updated.push(existing.id);
          } else if (moved) save(existing);
          continue;
        }
        remember(t, mine);
        if (ch.there.length || moved) res.updated.push(existing.id);
        else res.unchanged++;
        if (ch.there.length || moved || existing.synced !== was.synced) save(existing);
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
      r.synced = `${mark(wordsOfTicket(t, parsed))} ${mark(wordsOfReq(r))}`;
      r.path = pathFor(r);
      save(r);
      reqs.push(r);
      res.created.push(r.id);
    }
    // one status comment per linked ticket, edited in place; the first sync only remembers where proof stands
    if (writes && src.comment !== false) {
      const now = loadReqs(repo);
      for (const t of tickets) {
        if (stop) break;
        const r = now.find((x) => isFor(x, t));
        const st = r && r.criteria.length ? await stateOf(r.id) : null;
        if (!r || !st) continue;
        const text = statusComment(st);
        const h = createHash("sha1").update(text.replace(/_Updated .*$/m, "")).digest("hex").slice(0, 12);
        const k = manyHubs && t.source === "github" ? t.url : `${t.source} ${t.key}`;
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
          const w = writerFor(src, env, f);
          // its id is only known to the computer that posted it: look for ours before posting another
          const mine = async () => (await w.comments(t)).find((c) => /^codeistory · \S+ .*criteria proved/.test(flat(c.text.replace(/\*\*/g, ""))))?.id ?? null;
          let id = prev.id ?? (await mine());
          try {
            id = await w.comment(t, text, id);
          } catch (e) {
            if (!id || !(e instanceof NotFound)) throw e;
            id = await w.comment(t, text, await mine()); // someone deleted it
          }
          comments[k] = { id, hash: h };
          res.comments++;
        } catch (e) {
          failed(`commenting on ${t.key}`, e);
        }
      }
    }
    if (!res.note) res.note = `${listed} ticket${listed === 1 ? "" : "s"}${more ? `, and the source has more: set "limit" above ${limitOf(src)} to read them` : ""}${left ? `, ${left} linked ones not looked at this time` : ""}`;
    results.push(res);
  }
  mkdirSync(join(repo, ".codeistory"), { recursive: true });
  if (!opts.dryRun) writeFileSync(join(repo, COMMENTS_FILE), JSON.stringify(comments, null, 1));
  writeFileSync(join(repo, SYNC_FILE), JSON.stringify({ at: new Date().toISOString(), results }, null, 1));
  return results;
}

/** A ticket for a requirement written here, in the first source that can take it (or the one named). */
function targetOf(repo: string, opts: { to?: string; env?: Env; gh?: () => boolean }): SourceConfig {
  const cfg = sourcesOf(repo, opts.env ?? process.env, opts);
  const src = cfg.sources.filter((s) => s.write !== false).find((s) => !opts.to || s.type === opts.to);
  if (!src) throw new UserError(opts.to ? `no ${opts.to} tracker to write to:\n${renderFound(cfg.found)}` : `no tracker to write to:\n${renderFound(cfg.found)}`);
  return src;
}

/** A ticket for a to-do, saying which requirement and ticket it's towards. Only ever when a person asks. */
export async function pushTodo(repo: string, db: DB, id: string, opts: { to?: string; env?: Env; fetch?: Fetch; gh?: () => boolean } = {}): Promise<WorkTicket> {
  const { todos } = await import("./questions.ts");
  const t = todos(repo, db).find((x) => x.id === id);
  if (!t) throw new UserError(`no to-do ${id} (cis todo lists them)`);
  if (t.ticket) throw new UserError(`${id} is already ${t.ticket.source} ${t.ticket.key} (${t.ticket.url})`);
  if (t.done) throw new UserError(`${id} is already done`);
  const src = targetOf(repo, opts);
  const r = t.req ? loadReqs(repo).find((x) => x.id === t.req!.split("/")[0]) : null;
  const body = [t.text, "", `Why: ${t.why}.`, ...(r ? ["", `Part of ${r.id} ${r.title}${r.source ? ` (${r.source.replace(/^\S+ /, "")})` : ""}.`] : [])].join("\n");
  const { writerFor } = await import("./tracker-write.ts");
  const made = await writerFor(src, opts.env ?? process.env, opts.fetch ?? fetch).create(t.text.length > 120 ? `${t.text.slice(0, 119)}…` : t.text, body, []);
  const w: WorkTicket = { item: id, text: t.text, source: src.type, key: made.key, url: made.url, status: "open", at: new Date().toISOString().slice(0, 10) };
  saveWorkTicket(repo, w);
  return w;
}

export async function pushRequirement(repo: string, id: string, opts: { to?: string; env?: Env; fetch?: Fetch; gh?: () => boolean } = {}): Promise<Req> {
  const env = opts.env ?? process.env;
  const r = loadReqs(repo).find((x) => x.id === id);
  if (!r) throw new UserError(`no requirement ${id}`);
  if (r.source) throw new UserError(`${id} is already ${r.source}${r.url ? ` (${r.url})` : ""}`);
  const src = targetOf(repo, opts);
  const { writerFor } = await import("./tracker-write.ts");
  const texts = r.criteria.map((c) => c.text.trim());
  const t = await writerFor(src, env, opts.fetch ?? fetch).create(r.title, r.outcome, texts);
  r.source = `${src.type} ${t.key}`;
  r.url = t.url;
  // what the ticket says now, as the next sync will read it
  let there = words(r.title, r.outcome, texts);
  try {
    there = wordsOfTicket(await READERS[src.type](src, repo, env, opts.fetch ?? fetch).get(t.key));
  } catch {}
  r.synced = `${mark(there)} ${mark(wordsOfReq(r))}`;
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
    if (r.differs?.length) out.push(`  changed here, and the ticket still says the old one: ${r.differs.join(", ")}. Only criteria are written back: change it there too.`);
    if (r.gone?.length) out.push(`  linked tickets not found (deleted, moved, or this login can't see them): ${r.gone.join(", ")}`);
    if (r.planned.length) out.push(`  would write: ${r.planned.join("; ")}`);
  }
  return out.join("\n");
}
