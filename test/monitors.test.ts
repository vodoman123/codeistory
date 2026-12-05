/** Alerts and errors from monitoring tools (#55): read-only, tokens from the environment, never stored. */

import "../src/quiet.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

const { syncMonitors } = await import("../src/monitors.ts");

const ENV = {
  SENTRY_AUTH_TOKEN: "sntrys_secret", SENTRY_ORG: "acme", SENTRY_PROJECTS: "web",
  DD_API_KEY: "dd-secret", DD_APP_KEY: "dd-app-secret",
  GRAFANA_URL: "https://grafana.acme.test", GRAFANA_TOKEN: "glsa_secret",
  PROMETHEUS_URL: "http://prom.acme.test:9090",
  NEW_RELIC_API_KEY: "NRAK-secret", NEW_RELIC_ACCOUNT_ID: "42",
  PAGERDUTY_TOKEN: "pd-secret",
  CIS_CLOUDWATCH: "1",
};

const RESPONSES: [RegExp, unknown][] = [
  [/sentry\.io\/api\/0\/projects\/acme\/web\/rules\//, [{ id: 7, name: "Any new issue" }]],
  [/sentry\.io\/api\/0\/projects\/acme\/web\/issues\//, [{ id: "11", title: "Error: Recipient has already signed", count: "1204", lastSeen: "2026-12-05T10:00:00Z", permalink: "https://sentry.io/i/11" }]],
  [/sentry\.io\/api\/0\/organizations\/acme\/issues\/11\/events\/latest\//, { entries: [{ type: "exception", data: { values: [{ stacktrace: { frames: [{ filename: "node_modules/x.js", inApp: false, lineno: 1 }, { filename: "app:///packages/lib/server-only/field/sign-field-with-token.ts", inApp: true, lineno: 103 }] } }] } }] }],
  [/sentry\.io\/api\/0\/organizations\/acme\/alert-rules\//, [{ id: 3, name: "Error spike", aggregate: "count()", query: "event.type:error", dataset: "events" }]],
  [/api\.datadoghq\.com\/api\/v1\/monitor/, [{ id: 99, name: "Payments failing", query: "sum(last_5m):sum:payments.failed{*}.as_count() > 5" }]],
  [/grafana\.acme\.test\/api\/v1\/provisioning\/alert-rules/, [{ uid: "g1", title: "Slow sign-ins", data: [{ model: { expr: "histogram_quantile(0.9, rate(signin_duration_seconds_bucket[5m])) > 1" } }] }]],
  [/prom\.acme\.test:9090\/api\/v1\/rules/, { data: { groups: [{ name: "app", rules: [{ name: "QueueBacklog", query: "jobs_pending_total > 100" }] } ] } }],
  [/api\.newrelic\.com\/graphql/, { data: { actor: { account: { alerts: { nrqlConditionsSearch: { nrqlConditions: [{ id: "5", name: "Exports failing", nrql: { query: "SELECT sum(exports.failed) FROM Metric" } }] } } } } } }],
  [/api\.pagerduty\.com\/services/, { services: [{ name: "Signing API" }] }],
  [/api\.pagerduty\.com\/incidents/, { incidents: [{ title: "Payments failing", service: { summary: "Signing API" }, created_at: "2026-12-01T00:00:00Z", html_url: "https://acme.pagerduty.com/i/1" }] }],
];

test("every tool: rules, Sentry issues located in the repo, PagerDuty incidents, CloudWatch through the aws CLI", async () => {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const fakeFetch = (async (url: string, init: any) => {
    seen.push({ url, headers: init.headers });
    const hit = RESPONSES.find(([re]) => re.test(url));
    if (!hit) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => hit[1] };
  }) as any;
  const fakeAws = ((cmd: string, args: string[]) => {
    assert.deepEqual([cmd, ...args], ["aws", "cloudwatch", "describe-alarms", "--output", "json"]);
    return Buffer.from(JSON.stringify({ MetricAlarms: [{ AlarmName: "DLQ", Namespace: "AWS/SQS", MetricName: "ApproximateNumberOfMessagesVisible" }] }));
  }) as any;
  const m = await syncMonitors(ENV, ["packages/lib/server-only/field/sign-field-with-token.ts"], fakeFetch, fakeAws);

  assert.deepEqual(m.tools.map((t) => [t.tool, t.ok]), [["sentry", true], ["datadog", true], ["grafana", true], ["prometheus", true], ["newrelic", true], ["pagerduty", true], ["cloudwatch", true]]);
  const rule = (tool: string) => m.rules.filter((r) => r.tool === tool);
  assert.deepEqual(rule("sentry").map((r) => [r.name, r.errors]), [["Any new issue", true], ["Error spike", true]]);
  assert.deepEqual(rule("datadog")[0].metrics, ["payments.failed"]);
  assert.deepEqual(rule("grafana")[0].metrics, ["signin_duration_seconds_bucket"]);
  assert.deepEqual(rule("prometheus")[0].metrics, ["jobs_pending_total"]);
  assert.deepEqual(rule("newrelic")[0].metrics, ["exports.failed"]);
  assert.deepEqual(rule("cloudwatch")[0].metrics, ["ApproximateNumberOfMessagesVisible"]);
  assert.deepEqual(m.issues.map((i) => [i.count, i.at]), [[1204, "packages/lib/server-only/field/sign-field-with-token.ts:103"]], "the in-app frame, mapped to this repo");
  assert.deepEqual(m.incidents.map((i) => i.service), ["Signing API"]);

  // credentials go in headers only, and never into what's stored
  assert.ok(seen.every((s) => !/secret/.test(s.url)), "no token in a URL");
  assert.ok(!/secret/.test(JSON.stringify(m)), "no token in the stored result");
});

test("a tool that fails is reported; the others still sync; nothing configured, nothing called", async () => {
  const fakeFetch = (async (url: string) => (/datadoghq/.test(url) ? { ok: false, status: 403, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ data: { groups: [] } }) })) as any;
  const m = await syncMonitors({ DD_API_KEY: "a", DD_APP_KEY: "b", PROMETHEUS_URL: "http://p" }, [], fakeFetch);
  assert.deepEqual(m.tools.map((t) => [t.tool, t.ok, t.note]), [["datadog", false, "403 from api.datadoghq.com"], ["prometheus", true, "0 rules"]]);
  let called = false;
  const none = await syncMonitors({}, [], (async () => ((called = true), {})) as any);
  assert.deepEqual([none.tools, called], [[], false]);
});
