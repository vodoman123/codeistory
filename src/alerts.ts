/**
 * Alerts kept as code (#54), matched to the code that emits what they watch.
 *
 * Rules are found in this repo, or in another (`--rules <path>`: alert rules usually live in an infrastructure repo):
 *   - Prometheus / Alertmanager rule files and PrometheusRule resources (`alert:` + `expr:`), Grafana alert
 *     provisioning (`title:` + `expr:`)
 *   - Terraform: datadog_monitor, sentry_issue_alert, sentry_metric_alert, grafana_rule_group,
 *     newrelic_nrql_alert_condition, aws_cloudwatch_metric_alarm, aws_cloudwatch_log_metric_filter
 *   - Datadog monitors exported as JSON
 *   - AWS CDK alarms and log metric filters in TypeScript
 * Each rule's query is reduced to what it watches: metric names, log text, or errors in general (a Sentry issue
 * alert, a log monitor on status:error). The code side: metric names in calls and definitions (StatsD, prom-client,
 * prometheus_client, OpenTelemetry meters) and error-level log messages.
 *
 * `cis alerts` shows each rule with the code that feeds it, or "nothing emits this" (a rule left behind by a
 * rename), and metrics no rule watches. Readiness uses it to say whether a failure's signal would page anyone.
 */

import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import * as gitlog from "./gitlog.ts";

export type AlertTool = "prometheus" | "grafana" | "datadog" | "sentry" | "newrelic" | "cloudwatch";

export interface AlertRule {
  tool: AlertTool;
  name: string;
  at: string; // path:line (prefixed with the rules repo's folder name when it's another repo)
  query: string;
  metrics: string[]; // metric names it watches, as written
  logText: string[]; // log text it matches
  errors: boolean; // it fires on errors in general (Sentry issues, error-level logs, error counts)
  /** Its state in the monitoring tool when last synced (#63): ok, firing, pending, nodata; absent for rules kept as code. */
  state?: "ok" | "firing" | "pending" | "nodata" | null;
}

const PROM_WORDS = new Set(
  "sum avg min max count rate irate increase delta idelta deriv by without on ignoring group_left group_right bool and or unless offset histogram_quantile quantile topk bottomk absent absent_over_time avg_over_time max_over_time min_over_time sum_over_time count_over_time quantile_over_time stddev stdvar time vector scalar label_replace label_join clamp_min clamp_max ceil floor round abs predict_linear changes resets sort sort_desc year month day_of_month day_of_week hour minute timestamp stddev_over_time last_over_time present_over_time m s h d w y inf nan".split(" "),
);

/** Metric names in a PromQL expression. */
export function promMetrics(expr: string): string[] {
  // a selector by name pattern: {__name__=~"otelcol_exporter_send_failed_.*"} → that pattern, kept as written
  const byName = [...expr.matchAll(/__name__\s*=~?\s*"([^"]+)"/g)].map((m) => m[1]);
  const bare = expr
    .replace(/\{[^}]*\}/g, " ") // label matchers
    .replace(/\[[^\]]*\]/g, " ") // ranges
    .replace(/"[^"]*"|'[^']*'/g, " ")
    .replace(/\b(by|without|on|ignoring|group_left|group_right)\s*\([^)]*\)/g, " "); // grouping labels
  const out = new Set<string>();
  for (const m of bare.matchAll(/(?<![\w.])([a-zA-Z_:][a-zA-Z0-9_:]*)(?![\w(])/g)) {
    const w = m[1];
    if (PROM_WORDS.has(w.toLowerCase()) || /^\d/.test(w) || (w.length < 3 && w !== "up")) continue;
    // functions and keywords are single lowercase words; metric names have a namespace (payments_total), or are
    // camelCase (SNMP's ifHCInOctets), or are `up` (target health)
    if (/^[a-z]+$/.test(w) && w !== "up") continue;
    out.add(w);
  }
  return [...out, ...byName];
}

/** Datadog: `avg(last_5m):sum:payments.failed{env:prod}` → payments.failed; log queries → their quoted text. */
export function datadogWatch(query: string): Pick<AlertRule, "metrics" | "logText" | "errors"> {
  const metrics = [...query.matchAll(/(?:^|[(:,\s])(?:avg|sum|min|max|count|p\d+|pct\d+):([\w.]+)\{/g)].map((m) => m[1]);
  const isLog = /^\s*logs\(/.test(query) || /\blogs\(/.test(query);
  // the search inside logs("…"): quoted phrases in it are the log text it matches
  const search = (/logs\(\s*"((?:[^"\\]|\\.)*)"\s*\)/.exec(query)?.[1] ?? "").replace(/\\"/g, '"');
  const logText = isLog ? [...search.matchAll(/"([^"]{3,})"/g)].map((m) => m[1]) : [];
  const errors = /status:\s*error|@level:error|error_rate|errors?\b/i.test(query) && (isLog || /error/i.test(query));
  return { metrics, logText, errors };
}

/** The `{…}` body of a block that starts at `open` (index of the `{`), with strings respected roughly. */
function blockAt(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
}
const hcl = (body: string, key: string) => {
  const m = new RegExp(`\\b${key}\\s*=\\s*(?:"((?:[^"\\\\]|\\\\.)*)"|<<-?(\\w+)\\n([\\s\\S]*?)\\n\\s*\\2)`).exec(body);
  // HCL string escapes, left to right: \\ is a backslash, \" a quote, \n a newline
  return m ? (m[1] !== undefined ? m[1].replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c === "t" ? "\t" : c)) : (m[3] ?? "")) : "";
};
const lineOf = (src: string, i: number) => src.slice(0, i).split("\n").length;

export function parseRules(path: string, src: string): AlertRule[] {
  const out: AlertRule[] = [];
  if (/\.(ya?ml)$/.test(path)) {
    // Prometheus rules / PrometheusRule (`- alert: X` … `expr: …`), Grafana provisioning (`title: X` … `expr: …`)
    const lines = src.split("\n");
    let name = "";
    let nameLine = 0;
    let tool: AlertTool = "prometheus";
    for (let i = 0; i < lines.length; i++) {
      const a = /^\s*-?\s*(alert|title):\s*["']?(.+?)["']?\s*$/.exec(lines[i]);
      if (a) {
        name = a[2];
        nameLine = i + 1;
        tool = a[1] === "title" ? "grafana" : "prometheus";
        continue;
      }
      const e = /^(\s*)-?\s*expr:\s*(.*)$/.exec(lines[i]);
      if (e && name) {
        let expr = e[2].trim();
        if (/^[|>][-+]?$/.test(expr) || expr === "") {
          // a block scalar: the more-indented lines below
          const ind = e[1].length;
          const body: string[] = [];
          for (let j = i + 1; j < lines.length && (lines[j].trim() === "" || lines[j].search(/\S/) > ind); j++) body.push(lines[j].trim());
          expr = body.join(" ");
        }
        expr = expr.replace(/^["']|["']$/g, "");
        out.push({ tool, name, at: `${path}:${nameLine}`, query: expr, metrics: promMetrics(expr), logText: [], errors: false });
        if (tool === "prometheus") name = "";
      }
    }
  } else if (path.endsWith(".tf")) {
    for (const m of src.matchAll(/resource\s+"(\w+)"\s+"([\w-]+)"\s*\{/g)) {
      const type = m[1];
      const body = blockAt(src, m.index! + m[0].length - 1);
      const at = `${path}:${lineOf(src, m.index!)}`;
      const name = hcl(body, "name") || hcl(body, "alarm_name") || hcl(body, "title") || m[2];
      if (type === "datadog_monitor") {
        const q = hcl(body, "query");
        out.push({ tool: "datadog", name, at, query: q, ...datadogWatch(q) });
      } else if (type === "sentry_issue_alert") {
        out.push({ tool: "sentry", name, at, query: "issues", metrics: [], logText: [], errors: true });
      } else if (type === "sentry_metric_alert") {
        const q = `${hcl(body, "aggregate")} ${hcl(body, "query")}`.trim();
        out.push({ tool: "sentry", name, at, query: q, metrics: [], logText: [], errors: /error|failure|crash/i.test(q) || /count\(\)/.test(q) });
      } else if (type === "grafana_rule_group") {
        for (const r of body.matchAll(/rule\s*\{/g)) {
          const rb = blockAt(body, r.index! + r[0].length - 1);
          const expr = (/\\?"expr\\?"\s*[:=]\s*\\?"((?:[^"\\]|\\.)*)\\?"/.exec(rb)?.[1] ?? /expr\s*=\s*"([^"]*)"/.exec(rb)?.[1] ?? "").replace(/\\"/g, '"');
          out.push({ tool: "grafana", name: hcl(rb, "name") || name, at, query: expr, metrics: promMetrics(expr), logText: [], errors: false });
        }
      } else if (type === "newrelic_nrql_alert_condition") {
        const q = /nrql\s*\{[\s\S]*?query\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(body)?.[1] ?? "";
        const metrics = [...q.matchAll(/(?:sum|average|max|min|count|latest|rate)\(\s*([\w.]+)\s*[,)]/gi)].map((x) => x[1]).filter((x) => x !== "*");
        out.push({ tool: "newrelic", name, at, query: q, metrics, logText: [...q.matchAll(/message\s+LIKE\s+'%?([^'%]+)%?'/gi)].map((x) => x[1]), errors: /TransactionError|error/i.test(q) });
      } else if (type === "aws_cloudwatch_metric_alarm") {
        const metric = hcl(body, "metric_name");
        out.push({ tool: "cloudwatch", name, at, query: `${hcl(body, "namespace")} ${metric}`.trim(), metrics: metric ? [metric] : [], logText: [], errors: /error|fault|5xx/i.test(metric) });
      } else if (type === "aws_cloudwatch_log_metric_filter") {
        // turns log lines into a metric; an alarm on that metric alerts on those log lines
        const pattern = hcl(body, "pattern");
        const metric = /metric_transformation\s*\{[\s\S]*?name\s*=\s*"([^"]+)"/.exec(body)?.[1] ?? "";
        out.push({ tool: "cloudwatch", name: `log filter → ${metric}`, at, query: pattern, metrics: metric ? [metric] : [], logText: [...pattern.matchAll(/"([^"]{3,})"/g)].map((x) => x[1]).concat(/^[\w ]{3,}$/.test(pattern) ? [pattern] : []), errors: /error/i.test(pattern) });
      }
    }
  } else if (path.endsWith(".json")) {
    // Datadog monitors exported as JSON: one object or a list
    let data: any;
    try {
      data = JSON.parse(src);
    } catch {
      return out;
    }
    for (const m of [data].flat()) {
      if (!m || typeof m.query !== "string" || typeof m.type !== "string" || !/alert|monitor|check/.test(m.type)) continue;
      out.push({ tool: "datadog", name: String(m.name ?? "monitor"), at: `${path}:1`, query: m.query, ...datadogWatch(m.query) });
    }
  } else if (/\.(ts|js)$/.test(path) && /aws-cloudwatch|aws_cloudwatch|cloudwatch\./.test(src)) {
    // AWS CDK: new cloudwatch.Alarm / metric.createAlarm with a metricName; new logs.MetricFilter with a pattern
    for (const m of src.matchAll(/metricName:\s*['"]([\w./-]+)['"]/g)) {
      const around = src.slice(Math.max(0, m.index! - 400), m.index! + 400);
      if (!/Alarm|createAlarm/.test(around)) continue;
      out.push({ tool: "cloudwatch", name: /alarmName:\s*['"]([^'"]+)['"]/.exec(around)?.[1] ?? m[1], at: `${path}:${lineOf(src, m.index!)}`, query: m[1], metrics: [m[1]], logText: [], errors: /error|fault|5xx/i.test(m[1]) });
    }
    for (const m of src.matchAll(/new\s+\w*\.?MetricFilter\([\s\S]{0,600}?FilterPattern\.\w+\(([^)]*)\)/g)) {
      const text = [...m[1].matchAll(/['"]([^'"]{3,})['"]/g)].map((x) => x[1]);
      out.push({ tool: "cloudwatch", name: "log metric filter", at: `${path}:${lineOf(src, m.index!)}`, query: m[1], metrics: [], logText: text, errors: text.some((t) => /error/i.test(t)) });
    }
  }
  return out;
}

export function findRules(repo: string, extra: string[] = []): AlertRule[] {
  const out: AlertRule[] = [];
  for (const root of [repo, ...extra]) {
    let files: string[] = [];
    try {
      files = gitlog.listFiles(root);
    } catch {
      continue;
    }
    const prefix = root === repo ? "" : `${relative(repo, root) || root}/`;
    for (const f of files) {
      if (!/\.(ya?ml|tf|json|ts|js)$/.test(f) || /node_modules|\/dist\/|package(-lock)?\.json$|tsconfig/.test(f)) continue;
      let src = "";
      try {
        src = readFileSync(join(root, f), "utf8");
      } catch {
        continue;
      }
      if (src.length > 2_000_000) continue;
      if (/\.ya?ml$/.test(f) && !/\bexpr:/.test(src)) continue;
      if (/\.json$/.test(f) && !/"query"/.test(src)) continue;
      if (/\.tf$/.test(f) && !/resource\s+"(datadog_monitor|sentry_|grafana_rule_group|newrelic_nrql_alert_condition|aws_cloudwatch_)/.test(src)) continue;
      for (const r of parseRules(f, src)) out.push({ ...r, at: prefix + r.at });
    }
  }
  return out;
}

// ---- what the code emits

export interface Emitted {
  name: string; // the metric name, or the log message
  kind: "metric" | "event" | "log";
  at: string;
}

/** Metric names and error-level log messages written in code. */
export function emittedNames(repo: string, paths: string[]): Emitted[] {
  const out: Emitted[] = [];
  const METRIC_CALL = /\b([\w.]*(?:metric|stats|statsd|dogstatsd|counter|histogram|gauge|meter|prom|instrument|timer)[\w.]*)\.(increment|incr|inc|decrement|decr|gauge|timing|histogram|observe|distribution|count|set)\(\s*['"`]([\w.:-]+)['"`]/gi;
  const DEFS = [
    /new\s+(?:\w+\.)?(?:Counter|Gauge|Histogram|Summary)\(\s*\{[^}]*?name:\s*['"`]([\w:]+)['"`]/g, // prom-client
    /\b(?:Counter|Gauge|Histogram|Summary|Info|Enum)\(\s*['"]([\w:]+)['"]/g, // prometheus_client (Python)
    /\.create(?:Counter|Histogram|UpDownCounter|ObservableGauge|ObservableCounter|Gauge)\(\s*['"`]([\w.:-]+)['"`]/g, // OpenTelemetry
    /\.create_(?:counter|histogram|up_down_counter|observable_gauge|gauge)\(\s*['"]([\w.:-]+)['"]/g,
  ];
  const ERROR_LOG = /\b[\w.]*(?:logger|log|logging|console)\.(?:error|exception|critical|fatal)\(\s*['"`]([^'"`]{4,120})['"`]/g;
  for (const p of paths) {
    let src = "";
    try {
      src = readFileSync(join(repo, p), "utf8");
    } catch {
      continue;
    }
    if (!/metric|stats|counter|histogram|gauge|meter|prom|Counter|Histogram|error\(|exception\(|critical\(/.test(src)) continue;
    for (const m of src.matchAll(METRIC_CALL)) out.push({ name: m[3], kind: "metric", at: `${p}:${lineOf(src, m.index!)}` });
    for (const re of DEFS) for (const m of src.matchAll(re)) out.push({ name: m[1], kind: "metric", at: `${p}:${lineOf(src, m.index!)}` });
    for (const m of src.matchAll(ERROR_LOG)) out.push({ name: m[1], kind: "log", at: `${p}:${lineOf(src, m.index!)}` });
  }
  return out;
}

/** payments.failed / payments_failed_total / payments-failed → payments_failed */
export const normMetric = (n: string) =>
  n
    .toLowerCase()
    .replace(/[.:-]/g, "_")
    .replace(/_(total|count|sum|bucket|created)$/, "");

export interface AlertMatch {
  rule: AlertRule;
  feeds: Emitted[]; // the code that emits what it watches
}

export function matchAlerts(rules: AlertRule[], emitted: Emitted[]): { rules: AlertMatch[]; unwatched: Emitted[] } {
  const byMetric = new Map<string, Emitted[]>();
  for (const e of emitted.filter((x) => x.kind !== "log")) byMetric.set(normMetric(e.name), [...(byMetric.get(normMetric(e.name)) ?? []), e]);
  const logs = emitted.filter((x) => x.kind === "log");
  const watched = new Set<string>();
  const matched = rules.map((rule) => {
    const feeds: Emitted[] = [];
    for (const m of rule.metrics) {
      // a name pattern from a {__name__=~"…"} selector matches every emitted name it covers
      const hits = /[.*+?()|[\]]/.test(m) && !/^[\w.:]+$/.test(m)
        ? [...byMetric.entries()].filter(([k]) => { try { return new RegExp(`^${normMetric(m)}$`).test(k); } catch { return false; } })
        : [[normMetric(m), byMetric.get(normMetric(m)) ?? []] as const];
      for (const [k, es] of hits) for (const e of es) (feeds.push(e), watched.add(k));
    }
    for (const t of rule.logText) for (const l of logs) if (l.name.toLowerCase().includes(t.toLowerCase())) feeds.push(l);
    return { rule, feeds };
  });
  const unwatched = [...byMetric.entries()].filter(([k]) => !watched.has(k)).map(([, v]) => v[0]);
  return { rules: matched, unwatched };
}

export function renderAlerts(m: ReturnType<typeof matchAlerts>, opts: { errorsWatched: boolean }): string {
  const out: string[] = [];
  if (!m.rules.length) out.push("No alert rules found in code. Most teams keep them in the monitoring tool or an infrastructure repo: `cis alerts --rules <path>` reads another repo; alerts from the tools themselves are planned (#55).");
  else {
    out.push(`${m.rules.length} alert rule${m.rules.length === 1 ? "" : "s"}:`, "");
    for (const { rule, feeds } of m.rules) {
      const what = rule.metrics.length ? `metric ${rule.metrics.join(", ")}` : rule.logText.length ? `logs matching ${rule.logText.map((t) => `"${t}"`).join(", ")}` : rule.errors ? "errors" : rule.query.slice(0, 60);
      const status = feeds.length
        ? `fed by ${feeds.slice(0, 2).map((f) => f.at).join(", ")}${feeds.length > 2 ? ` and ${feeds.length - 2} more` : ""}`
        : rule.metrics.length || rule.logText.length
          ? "nothing in the code emits this: renamed or removed? (or it comes from infrastructure, not this code)"
          : rule.errors
            ? "any reported error"
            : "";
      out.push(`  ${rule.tool.padEnd(10)} ${rule.name.slice(0, 50)}  ${rule.at}`, `             watches ${what} · ${status}`);
    }
  }
  if (m.unwatched.length) {
    out.push("", `Metrics the code emits that no alert watches (${m.unwatched.length}):`);
    for (const e of m.unwatched.slice(0, 20)) out.push(`  ${e.name}  ${e.at}`);
  }
  out.push("", opts.errorsWatched ? "Reported errors are alerted on (a rule watches errors in general)." : "No rule watches errors in general (a Sentry issue alert, an error-log monitor): an error being logged or reported doesn't page anyone.");
  return out.join("\n");
}
