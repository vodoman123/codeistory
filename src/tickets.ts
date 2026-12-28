/**
 * Tickets as a context source (#19): the PR behind each change, the issues it closes, and tracker keys.
 *
 * Links are explicit only: a squash-merge subject's "(#123)" or "Merge pull request #123" names the PR; a PR's
 * closing references ("Fixes #42") and "fixes #42" in commit messages name issues; "PAY-123"-style keys name
 * tickets in Jira or Linear (recorded as keys until those trackers are connected). No fuzzy matching.
 *
 * GitHub data comes through the user's `gh` login or a GITHUB_TOKEN; with neither, only the references parsed
 * from git are kept. A PR or issue labelled as a bug also marks its commit as a fix (#6), so fix detection no
 * longer depends on the commit message alone.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as gitlog from "./gitlog.ts";
import type { DB } from "./store.ts";
import { UserError } from "./store.ts";

const exec = promisify(execFile);

export interface Refs {
  pr: number | null;
  issues: number[];
  keys: string[];
}

// Look like tracker keys but aren't: standards, encodings, versions.
const NOT_KEYS = /^(UTF|ISO|SHA|MD|RFC|ES|TLS|SSL|HTTP|CVE|GHSA|IPV|X|AES|RSA|ECMA|PEP|COVID|WCAG|ASCII|CP|WIN|IE|NODE|PY|TS|V)-/;

export function parseRefs(subject: string, body = ""): Refs {
  const pr = /\(#(\d+)\)\s*$/.exec(subject)?.[1] ?? /^Merge pull request #(\d+)/.exec(subject)?.[1];
  const text = `${subject}\n${body}`;
  const issues = [...text.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)/gi)].map((m) => Number(m[1]));
  const keys = [...new Set([...text.matchAll(/\b([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/g)].map((m) => m[1]).filter((k) => !NOT_KEYS.test(k)))];
  return { pr: pr ? Number(pr) : null, issues: [...new Set(issues)].filter((n) => String(n) !== pr), keys };
}

/** owner/name of the GitHub remote, if origin is on GitHub. */
export function githubRepo(repo: string): { owner: string; name: string } | null {
  const url = gitlog.git(repo, ["remote", "get-url", "origin"], false).trim();
  const m = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/.exec(url);
  return m ? { owner: m[1], name: m[2] } : null;
}

async function graphql(query: string): Promise<any> {
  if (process.env.GITHUB_TOKEN) {
    const res = await fetch(`${process.env.GITHUB_API_URL ?? "https://api.github.com"}/graphql`, {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.GITHUB_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ query }),
    });
    if (!res.ok) throw new Error(`GitHub GraphQL: ${res.status}`);
    return (await res.json()).data;
  }
  const { stdout } = await exec("gh", ["api", "graphql", "-f", `query=${query}`], { maxBuffer: 1 << 26 });
  return JSON.parse(stdout).data;
}

const BUG = /\b(bug|fix|regression|defect|incident|hotfix|crash)\b/i;

export interface SyncStats {
  commits: number;
  withRef: number;
  prsFetched: number;
  issues: number;
  fixesFromLabels: number;
  source: "github" | "git only";
}

/** Link every change in the change map to its PR, issues and keys; fetch PRs and issues from GitHub. */
export async function syncTickets(repo: string, db: DB, opts: { fetch?: boolean; say?: (m: string) => void } = {}): Promise<SyncStats> {
  const say = opts.say ?? (() => {});
  const commits = db.prepare("SELECT idx, sha, subject FROM commits WHERE idx > 0 ORDER BY idx").all() as { idx: number; sha: string; subject: string }[];
  if (!commits.length) throw new UserError("tickets link to the change map: run `cis index --history` first");
  // Full messages, for "fixes #42" in commit bodies.
  const bodies = new Map<string, string>();
  const out = gitlog.git(repo, ["log", "--format=%H%x1f%B%x00", "--first-parent", "HEAD"], false);
  for (const chunk of out.split("\0")) {
    const [sha, body] = chunk.trim().split("\x1f");
    if (sha && body !== undefined) bodies.set(sha, body);
  }
  const ins = db.prepare("INSERT OR IGNORE INTO change_tickets VALUES (?, ?, ?)");
  db.exec("DELETE FROM change_tickets");
  const prsWanted = new Set<number>();
  let withRef = 0;
  db.exec("BEGIN");
  for (const c of commits) {
    const r = parseRefs(c.subject, bodies.get(c.sha) ?? "");
    if (r.pr) {
      ins.run(c.sha, `#${r.pr}`, "pr");
      prsWanted.add(r.pr);
    }
    for (const n of r.issues) ins.run(c.sha, `#${n}`, "issue");
    for (const k of r.keys) ins.run(c.sha, k, "key");
    if (r.pr || r.issues.length || r.keys.length) withRef++;
  }
  db.exec("COMMIT");

  const gh = opts.fetch === false ? null : githubRepo(repo);
  let prsFetched = 0;
  let issues = 0;
  if (gh) {
    const have = new Set((db.prepare("SELECT key FROM tickets WHERE source = 'github-pr'").all() as { key: string }[]).map((r) => Number(r.key.slice(1))));
    const todo = [...prsWanted].filter((n) => !have.has(n));
    say(`fetching ${todo.length} pull requests from GitHub`);
    const put = db.prepare("INSERT OR REPLACE INTO tickets VALUES (?, ?, ?, ?, ?, ?, ?)");
    const link = db.prepare("INSERT OR IGNORE INTO change_tickets SELECT sha, ?, 'closes' FROM change_tickets WHERE key = ? AND how = 'pr'");
    for (let i = 0; i < todo.length; i += 40) {
      const batch = todo.slice(i, i + 40);
      const fields = batch
        .map((n) => `p${n}: pullRequest(number: ${n}) { number title body url state labels(first: 10) { nodes { name } } closingIssuesReferences(first: 10) { nodes { number title body url state labels(first: 10) { nodes { name } } } } }`)
        .join(" ");
      let data: any;
      try {
        data = await graphql(`query { repository(owner: "${gh.owner}", name: "${gh.name}") { ${fields} } }`);
      } catch (e) {
        say(`GitHub unavailable (${e instanceof Error ? e.message.split("\n")[0] : e}); keeping references from git only`);
        break;
      }
      db.exec("BEGIN");
      for (const n of batch) {
        const p = data?.repository?.[`p${n}`];
        if (!p) continue;
        put.run(`#${p.number}`, "github-pr", p.title, (p.body ?? "").slice(0, 4000), p.url, JSON.stringify(p.labels.nodes.map((l: any) => l.name)), p.state);
        prsFetched++;
        for (const iss of p.closingIssuesReferences.nodes) {
          put.run(`#${iss.number}`, "github-issue", iss.title, (iss.body ?? "").slice(0, 4000), iss.url, JSON.stringify(iss.labels.nodes.map((l: any) => l.name)), iss.state);
          link.run(`#${iss.number}`, `#${p.number}`);
          issues++;
        }
      }
      db.exec("COMMIT");
    }
  }

  // A bug-labelled PR or issue makes its commit a fix, whatever the message says (#6).
  const fixRows = db
    .prepare(
      `SELECT DISTINCT ct.sha FROM change_tickets ct JOIN tickets t ON t.key = ct.key
       WHERE t.labels != '[]'`,
    )
    .all() as { sha: string }[];
  let fixesFromLabels = 0;
  const labelsOf = db.prepare("SELECT t.labels FROM change_tickets ct JOIN tickets t ON t.key = ct.key WHERE ct.sha = ?");
  const mark = db.prepare("UPDATE commits SET is_fix = 1 WHERE sha = ? AND is_fix = 0");
  for (const r of fixRows) {
    const labels = (labelsOf.all(r.sha) as { labels: string }[]).flatMap((x) => JSON.parse(x.labels) as string[]);
    if (labels.some((l) => BUG.test(l))) fixesFromLabels += Number(mark.run(r.sha).changes);
  }
  return { commits: commits.length, withRef, prsFetched, issues, fixesFromLabels, source: gh ? "github" : "git only" };
}

/** The ticket-check work for this branch (#21): the ticket's words and the changed functions' code. */
export async function ticketCheckWork(repo: string, db: DB): Promise<{ instructions: string; promptVersion: string; items: any[] }> {
  const { buildCard, resolveRange } = await import("./card.ts");
  const { PROMPTS } = await import("./infer.ts");
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const range = resolveRange(repo);
  const card = await buildCard(repo, range);
  const ticket = [...card.tickets].sort((a, b) => Number(b.how === "closes") - Number(a.how === "closes")).find((t) => db.prepare("SELECT 1 FROM tickets WHERE key = ? AND title IS NOT NULL").get(t.key));
  const base = { instructions: PROMPTS.ticket.instructions, promptVersion: PROMPTS.ticket.version };
  if (!ticket) return { ...base, items: [] };
  const tk = db.prepare("SELECT key, title, body FROM tickets WHERE key = ?").get(ticket.key) as { key: string; title: string; body: string };
  const code = card.items
    .filter((i) => i.kind !== "removed")
    .slice(0, 25)
    .map((i) => {
      const row = db.prepare("SELECT start, end FROM functions WHERE id = ?").get(i.id) as { start: number; end: number } | undefined;
      if (!row) return `${i.path} ${i.name}() (${i.kind})`;
      const lines = readFileSync(join(repo, i.path), "utf8").split("\n");
      return `${i.path} ${i.name}() (${i.kind})\n` + lines.slice(row.start - 1, Math.min(row.end, row.start + 79)).map((l, k) => `${String(row.start + k).padStart(5)}  ${l}`).join("\n");
    })
    .join("\n\n");
  return {
    ...base,
    items: [{ kind: "ticket", target: `${tk.key}@${range.base}`, ticket: `${tk.key} ${tk.title}\n\n${tk.body ?? ""}`, code, context: { changed: card.items.map((i) => `${i.kind} ${i.id}`) } }],
  };
}

export interface TicketRef {
  key: string;
  how: string;
  title: string | null;
  url: string | null;
  labels: string[];
}

export function ticketsOf(db: DB, sha: string): TicketRef[] {
  return (
    db
      .prepare("SELECT ct.key, ct.how, t.title, t.url, t.labels FROM change_tickets ct LEFT JOIN tickets t ON t.key = ct.key WHERE ct.sha = ? ORDER BY ct.how = 'pr' DESC, ct.key")
      .all(sha) as any[]
  ).map((r) => ({ key: r.key, how: r.how, title: r.title, url: r.url, labels: r.labels ? JSON.parse(r.labels) : [] }));
}

/** Tickets for the current branch: references in its branch name and commits, and its open PR if `gh` knows it (unless `offline`). */
export async function branchTickets(repo: string, db: DB, base: string, offline = false): Promise<TicketRef[]> {
  const branch = gitlog.currentBranch(repo) ?? "";
  const msgs = gitlog.git(repo, ["log", "--format=%s%n%b", `${base}..HEAD`], false);
  const r = parseRefs("", `${branch.replace(/[/_]/g, " ")}\n${msgs}`);
  const out: TicketRef[] = [];
  const known = db.prepare("SELECT title, url, labels FROM tickets WHERE key = ?");
  const add = (key: string, how: string) => {
    if (out.some((t) => t.key === key)) return;
    const t = known.get(key) as any;
    out.push({ key, how, title: t?.title ?? null, url: t?.url ?? null, labels: t ? JSON.parse(t.labels) : [] });
  };
  if (!offline && branch && githubRepo(repo)) {
    try {
      const { stdout } = await exec("gh", ["pr", "view", branch, "--json", "number,title,body,url,closingIssuesReferences"], { cwd: repo });
      const pr = JSON.parse(stdout);
      // Keep them, so a ticket check (#21) can be verified against their words.
      const put = db.prepare("INSERT OR REPLACE INTO tickets VALUES (?, ?, ?, ?, ?, ?, ?)");
      put.run(`#${pr.number}`, "github-pr", pr.title, (pr.body ?? "").slice(0, 4000), pr.url, "[]", "OPEN");
      out.push({ key: `#${pr.number}`, how: "pr", title: pr.title, url: pr.url, labels: [] });
      for (const i of pr.closingIssuesReferences ?? []) {
        if (i.title) put.run(`#${i.number}`, "github-issue", i.title, (i.body ?? "").slice(0, 4000), i.url ?? null, "[]", "OPEN");
        out.push({ key: `#${i.number}`, how: "closes", title: i.title ?? null, url: i.url ?? null, labels: [] });
      }
    } catch {
      /* no PR for this branch yet, or no gh */
    }
  }
  for (const n of r.issues) add(`#${n}`, "issue");
  for (const k of r.keys) add(k, "key");
  return out;
}
