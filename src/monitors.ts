/**
 * Alerts and errors from monitoring tools (#55), read-only, with credentials from the environment (never stored,
 * never printed). Most alert rules live in the tool, not the repo; this brings them next to the code.
 *
 *   Sentry       SENTRY_AUTH_TOKEN, SENTRY_ORG [, SENTRY_PROJECTS=a,b] [, SENTRY_URL for self-hosted]
 *                issue alerts and metric alerts; the top unresolved issues with the in-app frame they fire at
 *   Datadog      DD_API_KEY, DD_APP_KEY [, DD_SITE=datadoghq.com]: monitors
 *   Grafana      GRAFANA_URL, GRAFANA_TOKEN: provisioned alert rules
 *   Prometheus   PROMETHEUS_URL: the rules it has loaded
 *   New Relic    NEW_RELIC_API_KEY, NEW_RELIC_ACCOUNT_ID [, NEW_RELIC_REGION=EU]: NRQL alert conditions
 *   PagerDuty    PAGERDUTY_TOKEN: services and their incidents in the last 30 days
 *   CloudWatch   the aws CLI's own credentials (AWS_PROFILE etc.): metric alarms
 * `cis alerts sync` fetches and stores them in the index; `cis alerts` and `cis readiness` use them with the rules
 * kept as code.
 */

import { execFileSync } from "node:child_process";
import { promMetrics, type AlertRule } from "./alerts.ts";
import type { DB } from "./store.ts";

export interface ToolIssue {
  tool: "sentry";
  title: string;
  count: number; // events in the period
  lastSeen: string;
  at: string | null; // repo-relative path:line of the top in-app frame, when it maps to a file here
  url: string;
}
export interface ToolIncident {
  tool: "pagerduty";
  title: string;
  service: string;
  created: string;
  url: string;
}
export interface MonitorSync {
  rules: AlertRule[];
  issues: ToolIssue[];
  incidents: ToolIncident[];
  services: { tool: string; name: string }[];
  tools: { tool: string; ok: boolean; note: string }[];
}

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

async function getJson(f: Fetch, url: string, headers: Record<string, string>, init: RequestInit = {}): Promise<any> {
  const res = await f(url, { ...init, headers: { accept: "application/json", ...headers, ...(init.headers as any) } });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  return res.json();
}

/** A frame's file, made repo-relative when the repo has a file whose path ends the same way. */
function toRepoPath(file: string | undefined, repoFiles: string[]): string | null {
  if (!file) return null;
  const clean = file.replace(/^(app:\/\/\/|webpack:\/\/\/?|~\/|\.\/|\/)+/, "");
  const parts = clean.split("/");
  for (let i = 0; i < parts.length; i++) {
    const tail = parts.slice(i).join("/");
    const hit = repoFiles.find((p) => p === tail || p.endsWith(`/${tail}`));
    if (hit) return hit;
  }
  return null;
}

export async function syncMonitors(env: Env = process.env, repoFiles: string[] = [], f: Fetch = fetch, run = execFileSync): Promise<MonitorSync> {
  const out: MonitorSync = { rules: [], issues: [], incidents: [], services: [], tools: [] };
  const attempt = async (tool: string, needs: boolean, fn: () => Promise<string>) => {
    if (!needs) return;
    try {
      out.tools.push({ tool, ok: true, note: await fn() });
    } catch (e) {
      out.tools.push({ tool, ok: false, note: (e as Error).message });
    }
  };

  // ---- Sentry
  await attempt("sentry", !!(env.SENTRY_AUTH_TOKEN && env.SENTRY_ORG), async () => {
    const base = (env.SENTRY_URL ?? "https://sentry.io").replace(/\/$/, "") + "/api/0";
    const h = { authorization: `Bearer ${env.SENTRY_AUTH_TOKEN}` };
    const org = env.SENTRY_ORG!;
    const projects = env.SENTRY_PROJECTS ? env.SENTRY_PROJECTS.split(",").map((s) => s.trim()) : ((await getJson(f, `${base}/organizations/${org}/projects/`, h)) as { slug: string }[]).map((p) => p.slug);
    for (const p of projects) {
      for (const r of (await getJson(f, `${base}/projects/${org}/${p}/rules/`, h)) as any[]) {
        out.rules.push({ tool: "sentry", name: r.name, at: `sentry:${p}/rules/${r.id}`, query: "issues", metrics: [], logText: [], errors: true });
      }
      for (const i of (await getJson(f, `${base}/projects/${org}/${p}/issues/?query=is:unresolved&statsPeriod=14d&sort=freq&limit=25`, h)) as any[]) {
        // the top in-app frame, from the latest event, when the issue doesn't carry it
        let frame: { filename?: string; abs_path?: string; lineno?: number } | undefined;
        try {
          const ev = await getJson(f, `${base}/organizations/${org}/issues/${i.id}/events/latest/`, h);
          const frames = (ev.entries ?? []).filter((e: any) => e.type === "exception").flatMap((e: any) => e.data.values ?? []).flatMap((v: any) => v.stacktrace?.frames ?? []);
          frame = [...frames].reverse().find((fr: any) => fr.inApp);
        } catch {}
        const path = toRepoPath(frame?.filename ?? frame?.abs_path ?? i.metadata?.filename, repoFiles);
        out.issues.push({ tool: "sentry", title: i.title, count: Number(i.count ?? 0), lastSeen: i.lastSeen, at: path ? `${path}:${frame?.lineno ?? 1}` : null, url: i.permalink });
      }
    }
    for (const r of (await getJson(f, `${base}/organizations/${org}/alert-rules/`, h)) as any[]) {
      const q = `${r.aggregate ?? ""} ${r.query ?? ""}`.trim();
      out.rules.push({ tool: "sentry", name: r.name, at: `sentry:alert-rules/${r.id}`, query: q, metrics: [], logText: [], errors: /error|failure|count\(\)/i.test(q) || r.dataset === "events" });
    }
    return `${projects.length} project${projects.length === 1 ? "" : "s"}`;
  });

  // ---- Datadog
  await attempt("datadog", !!(env.DD_API_KEY && env.DD_APP_KEY), async () => {
    const { datadogWatch } = await import("./alerts.ts");
    const monitors = (await getJson(f, `https://api.${env.DD_SITE ?? "datadoghq.com"}/api/v1/monitor`, { "DD-API-KEY": env.DD_API_KEY!, "DD-APPLICATION-KEY": env.DD_APP_KEY! })) as any[];
    const ddState = (x: string) => (x === "OK" ? "ok" : x === "Alert" || x === "Warn" ? "firing" : x === "No Data" ? "nodata" : null);
    for (const m of monitors) out.rules.push({ tool: "datadog", name: m.name, at: `datadog:monitor/${m.id}`, query: m.query, ...datadogWatch(String(m.query ?? "")), state: ddState(String(m.overall_state ?? "")) });
    return `${monitors.length} monitors`;
  });

  // ---- Grafana
  await attempt("grafana", !!(env.GRAFANA_URL && env.GRAFANA_TOKEN), async () => {
    const rules = (await getJson(f, `${env.GRAFANA_URL!.replace(/\/$/, "")}/api/v1/provisioning/alert-rules`, { authorization: `Bearer ${env.GRAFANA_TOKEN}` })) as any[];
    for (const r of rules) {
      const expr = (r.data ?? []).map((d: any) => d.model?.expr ?? d.model?.query ?? "").filter(Boolean).join(" ");
      out.rules.push({ tool: "grafana", name: r.title, at: `grafana:${r.uid}`, query: expr, metrics: promMetrics(expr), logText: [], errors: false });
    }
    return `${rules.length} rules`;
  });

  // ---- Prometheus
  await attempt("prometheus", !!env.PROMETHEUS_URL, async () => {
    const data = await getJson(f, `${env.PROMETHEUS_URL!.replace(/\/$/, "")}/api/v1/rules?type=alert`, {});
    let n = 0;
    for (const g of data?.data?.groups ?? [])
      for (const r of g.rules ?? []) {
        n++;
        out.rules.push({ tool: "prometheus", name: r.name, at: `prometheus:${g.name}/${r.name}`, query: r.query, metrics: promMetrics(r.query ?? ""), logText: [], errors: false, state: r.state === "firing" ? "firing" : r.state === "pending" ? "pending" : r.state === "inactive" ? "ok" : null });
      }
    return `${n} rules`;
  });

  // ---- New Relic (NerdGraph)
  await attempt("newrelic", !!(env.NEW_RELIC_API_KEY && env.NEW_RELIC_ACCOUNT_ID), async () => {
    const url = env.NEW_RELIC_REGION === "EU" ? "https://api.eu.newrelic.com/graphql" : "https://api.newrelic.com/graphql";
    const query = `{ actor { account(id: ${Number(env.NEW_RELIC_ACCOUNT_ID)}) { alerts { nrqlConditionsSearch { nrqlConditions { id name nrql { query } } } } } } }`;
    const data = await getJson(f, url, { "API-Key": env.NEW_RELIC_API_KEY!, "content-type": "application/json" }, { method: "POST", body: JSON.stringify({ query }) });
    const conds = data?.data?.actor?.account?.alerts?.nrqlConditionsSearch?.nrqlConditions ?? [];
    for (const c of conds) {
      const q = c.nrql?.query ?? "";
      const metrics = [...q.matchAll(/(?:sum|average|max|min|count|latest|rate)\(\s*([\w.]+)\s*[,)]/gi)].map((x: RegExpMatchArray) => x[1]).filter((x: string) => x !== "*");
      out.rules.push({ tool: "newrelic", name: c.name, at: `newrelic:condition/${c.id}`, query: q, metrics, logText: [], errors: /TransactionError|error/i.test(q) });
    }
    return `${conds.length} conditions`;
  });

  // ---- PagerDuty: who gets paged, and what paged them
  await attempt("pagerduty", !!env.PAGERDUTY_TOKEN, async () => {
    const h = { authorization: `Token token=${env.PAGERDUTY_TOKEN}`, accept: "application/vnd.pagerduty+json;version=2" };
    const services = ((await getJson(f, "https://api.pagerduty.com/services?limit=100", h)).services ?? []) as any[];
    for (const s of services) out.services.push({ tool: "pagerduty", name: s.name });
    const since = new Date(Date.now() - 30 * 86400_000).toISOString();
    const incidents = ((await getJson(f, `https://api.pagerduty.com/incidents?since=${encodeURIComponent(since)}&limit=100`, h)).incidents ?? []) as any[];
    for (const i of incidents) out.incidents.push({ tool: "pagerduty", title: i.title, service: i.service?.summary ?? "", created: i.created_at, url: i.html_url });
    return `${services.length} services, ${incidents.length} incidents in 30 days`;
  });

  // ---- CloudWatch, through the aws CLI (it handles credentials and request signing)
  await attempt("cloudwatch", env.CIS_CLOUDWATCH === "1" || !!(env.AWS_PROFILE || env.AWS_ACCESS_KEY_ID), async () => {
    const data = JSON.parse(run("aws", ["cloudwatch", "describe-alarms", "--output", "json"], { stdio: ["ignore", "pipe", "pipe"] }).toString());
    for (const a of data.MetricAlarms ?? []) out.rules.push({ tool: "cloudwatch", name: a.AlarmName, at: `cloudwatch:${a.AlarmName}`, query: `${a.Namespace} ${a.MetricName}`, metrics: a.MetricName ? [a.MetricName] : [], logText: [], errors: /error|fault|5xx/i.test(a.MetricName ?? ""), state: a.StateValue === "OK" ? "ok" : a.StateValue === "ALARM" ? "firing" : a.StateValue === "INSUFFICIENT_DATA" ? "nodata" : null });
    return `${(data.MetricAlarms ?? []).length} alarms`;
  });
  return out;
}

export function saveMonitors(db: DB, m: MonitorSync) {
  db.prepare("INSERT OR REPLACE INTO meta VALUES ('monitors', ?)").run(JSON.stringify({ ...m, synced: new Date().toISOString() }));
}

export function loadMonitors(db: DB): (MonitorSync & { synced: string }) | null {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'monitors'").get() as { value: string } | undefined;
  return row ? JSON.parse(row.value) : null;
}
