# Launch readiness

A go-live review for each app you deploy, drafted from the code.

[Back to the front page](../README.md)

`cis launch` drafts a launch readiness review (an operational readiness review, a go-live checklist) for each
app you deploy, from the code: `.codeistory/launch/<app>/launch-readiness.md` and a styled `.html` beside it
(`--out docs/launch` to keep them in the repo and review changes in pull requests). A deployable app is reviewed
with the workspace packages it ships. Each review has:

- **a verdict** (ready, ready with risks, not ready) and the rules that set it;
- **top risks**, each with its evidence (`path:line`) and where it came from: the code, alert rules, a live
  check, the repo, or a model's text checked against the lines it cites;
- **the main journey**, step by step with screenshots, and for every entry point: tests (including end-to-end
  tests that call it over HTTP), ways to fail and whether anything reports them, the success signal, whether
  alerts watch it, guards its siblings have that it lacks, the live check, and what it reaches outside the code;
- **how it's run**: health check, error tracking, tracing, metrics, alerts, feature flags, rate limiting,
  migrations and whether they can be undone, outbound calls without a timeout, CI running tests, deploy
  config, runbooks and owners, load tests, and committed placeholder secrets (low when the code refuses them);
- **open questions only an owner can answer** (capacity, rollback, on-call, dependencies, data, rollout,
  security, configuration), each with what the code suggests.

Nothing the code can't show is guessed. A sample: [the full-stack FastAPI template's API](examples/launch-readiness-fastapi-template.md).
