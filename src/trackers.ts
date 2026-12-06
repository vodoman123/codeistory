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
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
  return data
    .filter((i) => !i.pull_request)
    .map((i) => ({ source: "github" as const, key: `#${i.number}`, url: i.html_url, title: i.title, body: i.body ?? "", status: i.state, kind: (i.labels ?? []).map((l: any) => l.name).join(", ") || "issue", epic: i.milestone?.title ?? null, acceptance: null }));
}

async function gitlab(src: SourceConfig, _repo: string, env: Env, f: Fetch): Promise<Ticket[]> {
  need(env, "GITLAB_TOKEN");
  if (!src.project) throw new UserError('gitlab: set "project": "group/name"');
  const base = (env.GITLAB_URL ?? "https://gitlab.com").replace(/\/$/, "");
  const q = new URLSearchParams({ state: src.state === "all" ? "all" : "opened", per_page: String(Math.min(src.limit ?? 100, 100)) });
  if (src.labels?.length) q.set("labels", src.labels.join(","));
  const data = await getJson(f, `${base}/api/v4/projects/${encodeURIComponent(src.project)}/issues?${q}`, { headers: { "private-token": env.GITLAB_TOKEN! } });
  return data.map((i: any) => ({ source: "gitlab" as const, key: `${src.project}#${i.iid}`, url: i.web_url, title: i.title, body: i.description ?? "", status: i.state, kind: (i.labels ?? []).join(", ") || "issue", epic: i.epic?.title ?? i.milestone?.title ?? null, acceptance: null }));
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
    };
  });
}

async function linear(src: SourceConfig, _repo: string, env: Env, f: Fetch): Promise<Ticket[]> {
  need(env, "LINEAR_API_KEY");
  const filter = src.team ? `(filter: { team: { key: { eq: ${JSON.stringify(src.team)} } } }, first: ${Math.min(src.limit ?? 100, 100)})` : `(first: ${Math.min(src.limit ?? 100, 100)})`;
  const query = `{ issues${filter} { nodes { identifier title description url state { name } labels { nodes { name } } parent { identifier title } project { name } } } }`;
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
  }));
}

async function azure(src: SourceConfig, _repo: string, env: Env, f: Fetch): Promise<Ticket[]> {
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
    };
  });
}

async function shortcut(src: SourceConfig, _repo: string, env: Env, f: Fetch): Promise<Ticket[]> {
  need(env, "SHORTCUT_API_TOKEN");
  const q = new URLSearchParams({ query: src.query ?? "is:story", page_size: String(Math.min(src.limit ?? 25, 25)) });
  const data = await getJson(f, `https://api.app.shortcut.com/api/v3/search/stories?${q}`, { headers: { "shortcut-token": env.SHORTCUT_API_TOKEN! } });
  return (data.data ?? []).map((s: any) => ({ source: "shortcut" as const, key: `sc-${s.id}`, url: s.app_url, title: s.name, body: s.description ?? "", status: s.workflow_state_id ? String(s.workflow_state_id) : "", kind: s.story_type ?? "story", epic: s.epic_id ? `epic ${s.epic_id}` : null, acceptance: null }));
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

export interface SyncResult {
  source: string;
  ok: boolean;
  note: string;
  created: string[];
  updated: string[];
  unchanged: number;
}

/** Read every configured source and write or update requirements. */
export async function syncRequirements(repo: string, db: DB, opts: { env?: Env; fetch?: Fetch } = {}): Promise<SyncResult[]> {
  const cfg = loadSources(repo);
  if (!cfg?.sources?.length) throw new UserError(`No sources in ${SOURCES_FILE}. Run \`cis reqs import --init\`.`);
  const env = opts.env ?? process.env;
  const f = opts.fetch ?? fetch;
  const results: SyncResult[] = [];
  // which commits name which tickets, from git alone: what links imported features to the code that built them
  if (db.prepare("SELECT 1 FROM commits LIMIT 1").get()) await syncTickets(repo, db, { fetch: false });
  for (const src of cfg.sources) {
    const res: SyncResult = { source: src.type, ok: true, note: "", created: [], updated: [], unchanged: 0 };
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
        if (existing.synced === hash && existing.trackerStatus === t.status) {
          res.unchanged++;
          continue;
        }
        const textChanged = existing.synced !== hash;
        if (textChanged) {
          existing.title = t.title;
          existing.outcome = parsed.outcome || t.title;
          // keep each criterion's links when its words are the same
          existing.criteria = parsed.criteria.map((text, i): Criterion => {
            const same = existing.criteria.find((c) => c.text === text);
            return same ? { ...same, id: `A${i + 1}` } : { id: `A${i + 1}`, text, verify: "test", at: [], tests: [] };
          });
          // what people agreed to changed in the tracker: the code must follow, and they confirm again
          if (existing.status === "confirmed") existing.status = "changed";
          existing.notes = `${existing.notes ? existing.notes + "\n\n" : ""}Updated from ${t.key} on ${new Date().toISOString().slice(0, 10)}.`;
        }
        existing.synced = hash;
        existing.trackerStatus = t.status;
        existing.epic = t.epic;
        saveReq(repo, existing);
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
        synced: hash,
      };
      r.path = pathFor(r);
      saveReq(repo, r);
      reqs.push(r);
      res.created.push(r.id);
    }
    res.note = `${tickets.length} ticket${tickets.length === 1 ? "" : "s"}`;
    results.push(res);
  }
  writeFileSync(join(repo, SYNC_FILE), JSON.stringify({ at: new Date().toISOString(), results }, null, 1));
  return results;
}

export function lastSync(repo: string): { at: string; results: SyncResult[] } | null {
  try {
    return JSON.parse(readFileSync(join(repo, SYNC_FILE), "utf8"));
  } catch {
    return null;
  }
}

export function renderSync(rs: SyncResult[]): string {
  return rs
    .map((r) => `${r.ok ? "✓" : "✗"} ${r.source.padEnd(9)} ${r.ok ? `${r.note}: ${r.created.length} new (${r.created.join(", ") || "none"}), ${r.updated.length} updated, ${r.unchanged} unchanged` : r.note}`)
    .join("\n");
}
