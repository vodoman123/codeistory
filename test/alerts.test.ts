/** Alerts kept as code (#54): every format parsed, each rule matched to the code that feeds it. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const { promMetrics, parseRules, findRules, emittedNames, matchAlerts, normMetric } = await import("../src/alerts.ts");

test("PromQL: metric names, not functions, labels, ranges or grouping", () => {
  assert.deepEqual(promMetrics('sum(rate(payments_failed_total{env="prod"}[5m])) by (service) / sum(rate(payments_total[5m])) > 0.05').sort(), ["payments_failed_total", "payments_total"]);
  assert.deepEqual(promMetrics("histogram_quantile(0.99, sum(rate(http_request_duration_seconds_bucket[5m])) by (le)) > 2"), ["http_request_duration_seconds_bucket"]);
  assert.deepEqual(promMetrics("up == 0"), ["up"], "target health");
  assert.deepEqual(promMetrics("vector(1)"), [], "functions aren't metrics");
  assert.deepEqual(promMetrics("rate(ifHCInOctets[5m]) * 8 / ifSpeed > 0.8"), ["ifHCInOctets", "ifSpeed"], "camelCase SNMP names");
  assert.deepEqual(promMetrics('sum(rate({__name__=~"otelcol_exporter_send_failed_.*"}[5m]))'), ["otelcol_exporter_send_failed_.*"], "a name pattern");
  assert.equal(normMetric("payments.failed"), normMetric("payments_failed_total"));
});

test("every format: Prometheus, Grafana, Terraform (Datadog, Sentry, Grafana, New Relic, CloudWatch), Datadog JSON, CDK", () => {
  const prom = parseRules("ops/rules.yml", "groups:\n  - name: payments\n    rules:\n      - alert: PaymentsFailing\n        expr: |\n          sum(rate(payments_failed_total[5m])) > 1\n        for: 5m\n");
  assert.deepEqual(prom.map((r) => [r.tool, r.name, r.at, r.metrics]), [["prometheus", "PaymentsFailing", "ops/rules.yml:4", ["payments_failed_total"]]]);
  const grafana = parseRules("grafana/alerts.yaml", "groups:\n  - name: g\n    rules:\n      - title: Slow sign-ins\n        data:\n          - model:\n              expr: histogram_quantile(0.9, rate(signin_duration_seconds_bucket[5m])) > 1\n");
  assert.deepEqual(grafana.map((r) => [r.tool, r.name, r.metrics]), [["grafana", "Slow sign-ins", ["signin_duration_seconds_bucket"]]]);
  const tf = parseRules(
    "infra/alerts.tf",
    [
      'resource "datadog_monitor" "pay" {',
      '  name  = "Payment failures"',
      '  type  = "metric alert"',
      '  query = "sum(last_5m):sum:payments.failed{env:prod}.as_count() > 10"',
      "}",
      'resource "datadog_monitor" "logs" {',
      '  name  = "Webhook errors"',
      '  type  = "log alert"',
      '  query = "logs(\\"service:api status:error \\\\\\"webhook delivery failed\\\\\\"\\").index(\\"*\\").rollup(\\"count\\").last(\\"5m\\") > 5"',
      "}",
      'resource "sentry_issue_alert" "all" {',
      '  name = "New issues"',
      "}",
      'resource "newrelic_nrql_alert_condition" "jobs" {',
      '  name = "Jobs stuck"',
      '  nrql {',
      '    query = "SELECT sum(jobs.stuck) FROM Metric"',
      "  }",
      "}",
      'resource "aws_cloudwatch_metric_alarm" "dlq" {',
      '  alarm_name  = "Queue backing up"',
      '  metric_name = "ApproximateNumberOfMessagesVisible"',
      '  namespace   = "AWS/SQS"',
      "}",
    ].join("\n"),
  );
  assert.deepEqual(tf.map((r) => [r.tool, r.name, r.metrics, r.logText, r.errors]), [
    ["datadog", "Payment failures", ["payments.failed"], [], false],
    ["datadog", "Webhook errors", [], ["webhook delivery failed"], true],
    ["sentry", "New issues", [], [], true],
    ["newrelic", "Jobs stuck", ["jobs.stuck"], [], false],
    ["cloudwatch", "Queue backing up", ["ApproximateNumberOfMessagesVisible"], [], false],
  ]);
  const json = parseRules("datadog/monitors.json", JSON.stringify([{ name: "Signups dropped", type: "query alert", query: "sum(last_1h):sum:signups.completed{*}.as_count() < 1" }]));
  assert.deepEqual(json.map((r) => [r.tool, r.metrics]), [["datadog", ["signups.completed"]]]);
  const cdk = parseRules("infra/stack.ts", "import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';\nnew cloudwatch.Alarm(this, 'A', {\n  alarmName: 'Exports failing',\n  metric: new cloudwatch.Metric({ namespace: 'App', metricName: 'exports.failed' }),\n});\n");
  assert.deepEqual(cdk.map((r) => [r.tool, r.name, r.metrics]), [["cloudwatch", "Exports failing", ["exports.failed"]]]);
});

test("rules matched to the code that feeds them; a rule nothing feeds; metrics no rule watches; rules from another repo", () => {
  const app = mkdtempSync(join(tmpdir(), "cis-alerts-app-"));
  const infra = mkdtempSync(join(tmpdir(), "cis-alerts-infra-"));
  const w = (root: string, rel: string, t: string) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), t);
  };
  w(app, "src/pay.ts", "export function pay(o) {\n  if (!o.ok) {\n    statsd.increment('payments.failed');\n    logger.error('webhook delivery failed');\n  }\n  metrics.increment('payments.completed');\n}\n");
  w(app, "src/metrics.ts", "export const exportsFailed = new client.Counter({ name: 'exports_failed_total', help: 'x' });\n");
  w(infra, "rules.yml", "groups:\n  - rules:\n      - alert: PaymentsFailing\n        expr: rate(payments_failed_total[5m]) > 1\n      - alert: OldMetric\n        expr: rate(checkout_errors_total[5m]) > 1\n");
  for (const r of [app, infra]) execFileSync("sh", ["-c", `cd ${r} && git init -q && git add -A`]);
  const rules = findRules(app, [infra]);
  assert.equal(rules.length, 2);
  const m = matchAlerts(rules, emittedNames(app, ["src/pay.ts", "src/metrics.ts"]));
  const by = (n: string) => m.rules.find((x) => x.rule.name === n)!;
  assert.deepEqual(by("PaymentsFailing").feeds.map((f) => f.at), ["src/pay.ts:3"], "statsd's payments.failed is Prometheus's payments_failed_total");
  assert.deepEqual(by("OldMetric").feeds, [], "nothing emits checkout_errors: a rule left behind");
  assert.deepEqual(m.unwatched.map((e) => e.name).sort(), ["exports_failed_total", "payments.completed"]);
});
