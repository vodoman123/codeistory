/**
 * Writing back to trackers (#65): GitHub Issues, GitLab, Jira, Linear, Azure Boards, Shortcut.
 *
 * Three writes, each as small as it can be:
 *   criteria  a requirement's acceptance criteria changed here (an answered question, an edit in the page):
 *             replace the ticket's acceptance criteria and nothing else: its field when the tracker has one
 *             (Azure Boards, a Jira custom field), else the "Acceptance criteria" section of the description,
 *             else its checklist; added as a new section when it has none. Only the lines read as criteria are
 *             replaced: prose beside them, and the rest of the description, are kept.
 *   status    one comment per ticket saying what's proved, edited in place, never a stream of comments.
 *   create    a ticket for a requirement written here (only when asked: cis reqs push).
 *
 * Credentials are the same ones reading uses, from the environment or the tracker's CLI login.
 */

import { execFileSync } from "node:child_process";
import { adfText, htmlText, listItems, NotFound, RateLimited, request, type SourceConfig, type Ticket } from "./trackers.ts";
import { UserError } from "./store.ts";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

export interface Writer {
  /** Replace the ticket's acceptance criteria with these. */
  criteria(t: Ticket, criteria: string[]): Promise<void>;
  /** Post the status comment, or edit the one posted before; returns its id. */
  comment(t: Ticket, markdown: string, id: string | null): Promise<string>;
  /** The ticket's comments, as plain text, to find the status comment another computer posted. */
  comments(t: Ticket): Promise<{ id: string; text: string }[]>;
  /** A new ticket; returns it as reading would. */
  create(title: string, outcome: string, criteria: string[]): Promise<Pick<Ticket, "key" | "url" | "id">>;
}

// ---------------------------------------------------------------- text helpers

const AC_HEAD = /^[ \t]*(?:#{1,6}[ \t]*|\*\*|__)?(?:acceptance criteria|acceptance|definition of done|ac)\b[^\n]*$/im;

/** The criteria read from a text replaced by these, where the first one stood; every other line is kept. */
function replaceItems(text: string, criteria: string[], checksOnly = false): string | null {
  const its = listItems(text, checksOnly);
  if (!its.length) return null;
  const boxes = its.some((x) => x.box !== null);
  const done = new Set(its.filter((x) => /x/i.test(x.box ?? "")).map((x) => x.text));
  const gone = new Set(its.flatMap((x) => Array.from({ length: x.to - x.from + 1 }, (_, i) => x.from + i)));
  return text
    .split("\n")
    .flatMap((l, i) => (i === its[0].from ? criteria.map((c) => `- ${boxes ? `[${done.has(c) ? "x" : " "}] ` : ""}${c}`) : gone.has(i) ? [] : [l]))
    .join("\n");
}

/** A Markdown description with its acceptance criteria replaced (section, else checklist, else a new section). */
export function withCriteria(body: string, criteria: string[]): string {
  const list = criteria.map((c) => `- ${c}`).join("\n");
  const head = AC_HEAD.exec(body);
  if (head) {
    const start = head.index + head[0].length;
    const after = body.slice(start);
    const end = /^[ \t]*(?:#{1,6}[ \t]+|\*\*[^*\n]+\*\*[ \t]*$)/m.exec(after);
    const section = end ? after.slice(0, end.index) : after;
    const rest = end ? after.slice(end.index) : "";
    return `${body.slice(0, start)}${replaceItems(section, criteria) ?? `${section.trimEnd()}\n\n${list}\n${rest ? "\n" : ""}`}${rest}`;
  }
  const checked = replaceItems(body, criteria, true);
  if (checked !== null || !criteria.length) return checked ?? body;
  return `${body.trimEnd()}${body.trim() ? "\n\n" : ""}## Acceptance criteria\n\n${list}\n`;
}

const adfList = (items: string[]) => ({ type: "bulletList", content: items.map((c) => ({ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: c }] }] })) });
const isList = (n: any) => n?.type === "bulletList" || n?.type === "orderedList";
/** Nodes with their list items replaced by these, where the first list stood. An item whose words stay keeps its formatting. */
function adfItems(nodes: any[], criteria: string[]): any[] {
  const old = new Map(nodes.filter(isList).flatMap((n) => (n.content ?? []).map((li: any) => [adfText(li).replace(/^- /, "").trim(), li] as const)));
  const list: { type: string; content: any[] } = adfList(criteria);
  list.content = list.content.map((li, i) => old.get(criteria[i]) ?? li);
  const at = nodes.findIndex(isList);
  return at < 0 ? [...nodes, list] : nodes.flatMap((n, i) => (i === at ? [list] : isList(n) ? [] : [n]));
}
/** A Jira description (ADF) with its acceptance criteria section replaced, or added; other nodes kept as they are. */
export function adfWithCriteria(doc: any, criteria: string[]): any {
  const content: any[] = Array.isArray(doc?.content) ? [...doc.content] : typeof doc === "string" && doc.trim() ? [{ type: "paragraph", content: [{ type: "text", text: doc }] }] : [];
  const i = content.findIndex((n) => (n.type === "heading" || n.type === "paragraph") && AC_HEAD.test(adfText(n).trim()) && adfText(n).trim().length < 60);
  if (i >= 0) {
    let j = i + 1;
    while (j < content.length && content[j].type !== "heading") j++;
    content.splice(i + 1, j - i - 1, ...adfItems(content.slice(i + 1, j), criteria));
  } else if (criteria.length) content.push({ type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Acceptance criteria" }] }, adfList(criteria));
  return { type: "doc", version: 1, content };
}
/** Markdown-ish comment text as ADF: a paragraph per line, list lines as a list. */
export function adfOf(markdown: string): any {
  const content: any[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) content.push(adfList(list));
    list = [];
  };
  for (const line of markdown.split("\n")) {
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (li) list.push(li[1].replace(/\*\*/g, ""));
    else {
      flush();
      if (line.trim()) content.push({ type: "paragraph", content: [{ type: "text", text: line.replace(/\*\*|_/g, "") }] });
    }
  }
  flush();
  return { type: "doc", version: 1, content };
}
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const htmlList = (items: string[]) => `<ul>${items.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>`;
/** An Azure Boards acceptance field with its lists replaced where the first one stood; the text around them is kept. */
export function htmlWithItems(html: string, criteria: string[]): string {
  const top: [number, number][] = [];
  let depth = 0;
  for (const m of html.matchAll(/<(\/?)(?:ul|ol)\b[^>]*>/gi)) {
    if (!m[1] && depth++ === 0) top.push([m.index, html.length]);
    if (m[1] && depth > 0 && --depth === 0) top[top.length - 1][1] = m.index + m[0].length;
  }
  if (!top.length) return htmlList(criteria);
  return top.reduceRight((h, [a, b], i) => h.slice(0, a) + (i === 0 ? htmlList(criteria) : "") + h.slice(b), html);
}
const htmlOf = (md: string) =>
  md
    .split("\n")
    .map((l) => (/^\s*[-*]\s+/.test(l) ? `<li>${esc(l.replace(/^\s*[-*]\s+/, ""))}</li>` : l.trim() ? `<p>${esc(l).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")}</p>` : ""))
    .join("")
    .replace(/(<li>.*?<\/li>)+/g, (m) => `<ul>${m}</ul>`);

// ---------------------------------------------------------------- transport

/** Every page of a list of comments, ten at most. */
async function every(page: (n: number) => Promise<any[]>): Promise<any[]> {
  const out: any[] = [];
  for (let n = 1; n <= 10; n++) {
    const got = await page(n);
    out.push(...got);
    if (got.length < 100) break;
  }
  return out;
}
async function call(f: Fetch, method: string, url: string, headers: Record<string, string>, body?: unknown): Promise<any> {
  const res = await request(f, url, { method, headers: { accept: "application/json", "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) {
    let why = "";
    try {
      why = JSON.stringify(await res.json()).slice(0, 200);
    } catch {}
    const msg = `${method} ${new URL(url).host}: ${res.status}${why ? ` ${why}` : ""}`;
    throw res.status === 404 ? new NotFound(msg) : new Error(msg);
  }
  return res.status === 204 ? null : res.json().catch(() => null);
}

function githubWriter(src: SourceConfig, env: Env, f: Fetch): Writer {
  const [owner, name] = (src.repo ?? "").split("/");
  if (!owner || !name) throw new UserError("github: no repo to write to");
  const api = async (method: string, path: string, body?: unknown) => {
    if (env.GITHUB_TOKEN) return call(f, method, `${env.GITHUB_API_URL ?? "https://api.github.com"}${path}`, { authorization: `Bearer ${env.GITHUB_TOKEN}` }, body);
    try {
      return JSON.parse(execFileSync("gh", ["api", "-X", method, path, ...(body === undefined ? [] : ["--input", "-"])], { input: body === undefined ? "" : JSON.stringify(body), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }) || "null");
    } catch (e) {
      const why = String((e as any).stderr ?? (e as Error).message).trim().slice(0, 200);
      throw /HTTP 404/.test(why) ? new NotFound(why) : /rate limit/i.test(why) ? new RateLimited("GitHub asked to slow down: sync again later") : new Error(`gh api ${method} ${path}: ${why}`);
    }
  };
  const base = `/repos/${owner}/${name}`;
  return {
    criteria: async (t, cs) => void (await api("PATCH", `${base}/issues/${t.id}`, { body: withCriteria(t.body, cs) })),
    comment: async (t, md, id) => String((await api(id ? "PATCH" : "POST", id ? `${base}/issues/comments/${id}` : `${base}/issues/${t.id}/comments`, { body: md })).id),
    comments: async (t) => (await every((n) => api("GET", `${base}/issues/${t.id}/comments?per_page=100&page=${n}`))).map((c) => ({ id: String(c.id), text: c.body ?? "" })),
    create: async (title, outcome, cs) => {
      const i = await api("POST", `${base}/issues`, { title, body: withCriteria(outcome, cs) });
      return { key: `#${i.number}`, url: i.html_url, id: String(i.number) };
    },
  };
}

function gitlabWriter(src: SourceConfig, env: Env, f: Fetch): Writer {
  if (!env.GITLAB_TOKEN) throw new UserError("set GITLAB_TOKEN to write to GitLab");
  if (!src.project) throw new UserError('gitlab: set "project"');
  const base = `${(env.GITLAB_URL ?? "https://gitlab.com").replace(/\/$/, "")}/api/v4/projects/${encodeURIComponent(src.project)}`;
  const h = { "private-token": env.GITLAB_TOKEN };
  return {
    criteria: async (t, cs) => void (await call(f, "PUT", `${base}/issues/${t.id}`, h, { description: withCriteria(t.body, cs) })),
    comment: async (t, md, id) => String((await call(f, id ? "PUT" : "POST", `${base}/issues/${t.id}/notes${id ? `/${id}` : ""}`, h, { body: md })).id),
    comments: async (t) => (await every((n) => call(f, "GET", `${base}/issues/${t.id}/notes?per_page=100&page=${n}`, h))).map((c) => ({ id: String(c.id), text: c.body ?? "" })),
    create: async (title, outcome, cs) => {
      const i = await call(f, "POST", `${base}/issues`, h, { title, description: withCriteria(outcome, cs) });
      return { key: `${src.project}#${i.iid}`, url: i.web_url, id: String(i.iid) };
    },
  };
}

/** The project a Jira source reads, from its config or its JQL. */
export function jiraProject(src: SourceConfig): string | null {
  if (src.project) return src.project;
  const m = /project\s*(?:=|in\s*\()\s*"?([A-Z][A-Z0-9_]+)/i.exec(src.jql ?? "");
  return m ? m[1].toUpperCase() : null;
}

function jiraWriter(src: SourceConfig, env: Env, f: Fetch): Writer {
  for (const n of ["JIRA_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"]) if (!env[n]) throw new UserError(`set ${n} to write to Jira`);
  const base = env.JIRA_URL!.replace(/\/$/, "");
  const h = { authorization: `Basic ${Buffer.from(`${env.JIRA_EMAIL}:${env.JIRA_API_TOKEN}`).toString("base64")}` };
  return {
    criteria: async (t, cs) => {
      const raw = t.raw ?? {};
      // the acceptance field when the team uses one; else the description's section, other content kept
      const fields = src.acceptanceField
        ? { [src.acceptanceField]: typeof raw.acceptance === "string" ? (replaceItems(raw.acceptance, cs) ?? cs.map((c) => `- ${c}`).join("\n")) : { type: "doc", version: 1, content: raw.acceptance?.content?.some(isList) ? adfItems(raw.acceptance.content, cs) : [adfList(cs)] } }
        : { description: adfWithCriteria(raw.description, cs) };
      await call(f, "PUT", `${base}/rest/api/3/issue/${t.key}`, h, { fields });
    },
    comment: async (t, md, id) => String((await call(f, id ? "PUT" : "POST", `${base}/rest/api/3/issue/${t.key}/comment${id ? `/${id}` : ""}`, h, { body: adfOf(md) })).id),
    comments: async (t) => (await every(async (n) => (await call(f, "GET", `${base}/rest/api/3/issue/${t.key}/comment?maxResults=100&startAt=${(n - 1) * 100}`, h)).comments ?? [])).map((c) => ({ id: String(c.id), text: adfText(c.body) })),
    create: async (title, outcome, cs) => {
      const project = jiraProject(src);
      if (!project) throw new UserError('jira: set "project" (its key) to create issues');
      const fields: any = { project: { key: project }, summary: title, issuetype: { name: src.issueType ?? (cs.length ? "Story" : "Task") }, description: src.acceptanceField || !cs.length ? adfOf(outcome) : adfWithCriteria(outcome, cs) };
      if (src.acceptanceField && cs.length) fields[src.acceptanceField] = { type: "doc", version: 1, content: [adfList(cs)] };
      const i = await call(f, "POST", `${base}/rest/api/3/issue`, h, { fields });
      return { key: i.key, url: `${base}/browse/${i.key}`, id: i.key };
    },
  };
}

function linearWriter(src: SourceConfig, env: Env, f: Fetch): Writer {
  if (!env.LINEAR_API_KEY) throw new UserError("set LINEAR_API_KEY to write to Linear");
  const gql = async (query: string, variables: Record<string, unknown>) => {
    const r = await call(f, "POST", "https://api.linear.app/graphql", { authorization: env.LINEAR_API_KEY! }, { query, variables });
    if (r?.errors?.length) throw new Error(`Linear: ${r.errors[0].message}`);
    return r.data;
  };
  return {
    criteria: async (t, cs) => void (await gql("mutation($id: String!, $d: String!) { issueUpdate(id: $id, input: { description: $d }) { success } }", { id: t.id, d: withCriteria(t.body, cs) })),
    comment: async (t, md, id) =>
      id
        ? (await gql("mutation($id: String!, $b: String!) { commentUpdate(id: $id, input: { body: $b }) { comment { id } } }", { id, b: md })).commentUpdate.comment.id
        : (await gql("mutation($i: String!, $b: String!) { commentCreate(input: { issueId: $i, body: $b }) { comment { id } } }", { i: t.id, b: md })).commentCreate.comment.id,
    comments: async (t) => ((await gql("query($i: String!) { issue(id: $i) { comments(first: 100) { nodes { id body } } } }", { i: t.id })).issue?.comments?.nodes ?? []).map((c: any) => ({ id: c.id, text: c.body ?? "" })),
    create: async (title, outcome, cs) => {
      if (!src.team) throw new UserError('linear: set "team" (its key) to create issues');
      const team = (await gql("query($k: String!) { teams(filter: { key: { eq: $k } }) { nodes { id } } }", { k: src.team })).teams.nodes[0];
      if (!team) throw new UserError(`linear: no team ${src.team}`);
      const i = (await gql("mutation($t: String!, $n: String!, $d: String!) { issueCreate(input: { teamId: $t, title: $n, description: $d }) { issue { id identifier url } } }", { t: team.id, n: title, d: withCriteria(outcome, cs) })).issueCreate.issue;
      return { key: i.identifier, url: i.url, id: i.id };
    },
  };
}

function azureWriter(src: SourceConfig, env: Env, f: Fetch): Writer {
  const org = src.org ?? env.AZURE_DEVOPS_ORG;
  const project = src.project ?? env.AZURE_DEVOPS_PROJECT;
  if (!env.AZURE_DEVOPS_TOKEN || !org || !project) throw new UserError("set AZURE_DEVOPS_TOKEN (and the org and project) to write to Azure Boards");
  const base = `https://dev.azure.com/${org}/${encodeURIComponent(project)}/_apis/wit`;
  const auth = { authorization: `Basic ${Buffer.from(`:${env.AZURE_DEVOPS_TOKEN}`).toString("base64")}` };
  const patch = (url: string, ops: unknown[]) =>
    request(f, url, { method: url.includes("/$") ? "POST" : "PATCH", headers: { ...auth, "content-type": "application/json-patch+json", accept: "application/json" }, body: JSON.stringify(ops) }).then(async (r) => {
      if (!r.ok) throw new Error(`Azure Boards: ${r.status}`);
      return r.json();
    });
  const ac = "/fields/Microsoft.VSTS.Common.AcceptanceCriteria";
  return {
    criteria: async (t, cs) => void (await patch(`${base}/workitems/${t.id}?api-version=7.0`, [{ op: "add", path: ac, value: htmlWithItems(t.raw?.acceptance ?? "", cs) }])),
    comment: async (t, md, id) => String((await call(f, id ? "PATCH" : "POST", `${base}/workItems/${t.id}/comments${id ? `/${id}` : ""}?api-version=7.0-preview.3`, auth, { text: htmlOf(md) })).id),
    comments: async (t) => ((await call(f, "GET", `${base}/workItems/${t.id}/comments?$top=200&api-version=7.0-preview.3`, auth)).comments ?? []).map((c: any) => ({ id: String(c.id), text: htmlText(c.text ?? "") })),
    create: async (title, outcome, cs) => {
      const w = await patch(`${base}/workitems/$${encodeURIComponent(src.issueType ?? "User Story")}?api-version=7.0`, [
        { op: "add", path: "/fields/System.Title", value: title },
        { op: "add", path: "/fields/System.Description", value: htmlOf(outcome) },
        ...(cs.length ? [{ op: "add", path: ac, value: htmlList(cs) }] : []),
      ]);
      return { key: `AB#${w.id}`, url: `https://dev.azure.com/${org}/${encodeURIComponent(project)}/_workitems/edit/${w.id}`, id: String(w.id) };
    },
  };
}

function shortcutWriter(_src: SourceConfig, env: Env, f: Fetch): Writer {
  if (!env.SHORTCUT_API_TOKEN) throw new UserError("set SHORTCUT_API_TOKEN to write to Shortcut");
  const h = { "shortcut-token": env.SHORTCUT_API_TOKEN };
  const base = "https://api.app.shortcut.com/api/v3/stories";
  return {
    criteria: async (t, cs) => void (await call(f, "PUT", `${base}/${t.id}`, h, { description: withCriteria(t.body, cs) })),
    comment: async (t, md, id) => String((await call(f, id ? "PUT" : "POST", `${base}/${t.id}/comments${id ? `/${id}` : ""}`, h, { text: md })).id),
    comments: async (t) => ((await call(f, "GET", `${base}/${t.id}`, h)).comments ?? []).map((c: any) => ({ id: String(c.id), text: c.text ?? "" })),
    create: async () => {
      throw new UserError("creating Shortcut stories needs a workflow state: create the story in Shortcut, then cis reqs import links it");
    },
  };
}

const WRITERS: Record<SourceConfig["type"], (src: SourceConfig, env: Env, f: Fetch) => Writer> = { github: githubWriter, gitlab: gitlabWriter, jira: jiraWriter, linear: linearWriter, azure: azureWriter, shortcut: shortcutWriter };
export const writerFor = (src: SourceConfig, env: Env, f: Fetch): Writer => WRITERS[src.type](src, env, f);
