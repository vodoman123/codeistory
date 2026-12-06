# Launch readiness: app

> Drafted by codeistory from the code at a79cf1c on 2026-12-06. Each claim says where it came from: **code** (read from the source), **monitoring** (alert rules), **live check** (`cis shots` against the running app), **model** (written by a model and checked against the lines it cites), **repo** (files in the repository). Open questions need someone who knows; nothing there is guessed.

**What it is:** An API where people sign up, log in and manage their own items. *(model)*

## Verdict: Ready with risks

Accept or fix:

- No step of the main journey measures success
- create_user: two requests at once can both pass a check
- register_user: two requests at once can both pass a check
- No alert rules found

| | |
|---|---|
| Entry points | 24 |
| Functions on their flows with tests | 84% |
| Entry points with failures nothing reports | 0 |
| Entry points whose success is measured | 0 of 24 |
| Alert rules | 0 |
| Live checks | 6 taken, 0 failed |

## Top risks

| | Risk | Evidence | From |
|---|---|---|---|
| 🟠 Medium | **No step of the main journey measures success**<br>Nothing emits a metric or event when POST /api/v1/users/signup, POST /api/v1/login/access-token, POST /api/v1/items/, GET /api/v1/items/, DELETE /api/v1/items/{id} work: if one quietly stopped working (a broken form, a dependency returning empty), nothing would alert. | `backend/app/api/routes/users.py:146`<br>`backend/app/api/routes/login.py:23`<br>`backend/app/api/routes/items.py:61`<br>`backend/app/api/routes/items.py:13` | code |
| 🟠 Medium | **create_user: two requests at once can both pass a check**<br>Reads (crud.get_user_by_email), checks (user), then writes (crud.create_user) without a lock: a duplicate can be created. | `backend/app/api/routes/users.py:61`<br>`backend/app/api/routes/users.py:68` | code |
| 🟠 Medium | **register_user: two requests at once can both pass a check**<br>Reads (crud.get_user_by_email), checks (user), then writes (crud.create_user) without a lock: a duplicate can be created. | `backend/app/api/routes/users.py:151`<br>`backend/app/api/routes/users.py:158` | code |
| 🟠 Medium | **No alert rules found**<br>Only sentry's defaults (often an email on a new issue) may alert anyone, and nothing watches whether requests succeed. `cis alerts sync` reads the rules kept in monitoring tools. | — | monitoring |
| 🟠 Medium | **Sign-in endpoints have no rate limit**<br>No rate-limiting library, and the app has sign-in or password endpoints. | `backend/app/api/routes/users.py:103`<br>`backend/app/api/routes/login.py:23`<br>`backend/app/api/routes/login.py:45` | repo |
| ⚪ Low | **Placeholder secrets are committed, and checked**<br>Secrets with values like "changethis" are in the repo, but the code raises an error if they reach a deployment. Confirm every secret is covered by that check. | `backend/app/core/config.py:69`<br>`.env:6`<br>`.env:8` | code |

## The main journey

Sign up → Log in → Create an item → List your items → Delete an item *(model)*

### 1. Sign up

Lets anyone create an account with an email that isn't registered yet. *(model)*

| | |
|---|---|
| Where | `POST /api/v1/users/signup` at `backend/app/api/routes/users.py:146` |
| Tests | 4 of 4 functions reached by a test; 1 end-to-end test |
| Failures | 1 ways to fail; all reported; 1 expected (4xx) |
| Success signal | **none** |
| Alerts | errors **not watched**; success not watched |
| Leaves the code | database: sqlmodel |

### 2. Log in

Signs a user in with email and password and issues a time-limited token. *(model)*

| | |
|---|---|
| Where | `POST /api/v1/login/access-token` at `backend/app/api/routes/login.py:23` |
| Tests | 5 of 5 functions reached by a test; 4 end-to-end tests |
| Failures | 2 ways to fail; all reported; 2 expected (4xx) |
| Success signal | **none** |
| Alerts | errors **not watched**; success not watched |
| Leaves the code | database: sqlmodel |

### 3. Create an item

| | |
|---|---|
| Where | `POST /api/v1/items/` at `backend/app/api/routes/items.py:61` |
| Tests | 1 of 1 functions reached by a test; 1 end-to-end test |
| Failures | none |
| Success signal | **none** |
| Alerts | errors **not watched**; success not watched |
| Leaves the code | database: sqlmodel |

### 4. List your items

| | |
|---|---|
| Where | `GET /api/v1/items/` at `backend/app/api/routes/items.py:13` |
| Tests | 1 of 1 functions reached by a test; 1 end-to-end test |
| Failures | none |
| Success signal | **none** |
| Alerts | errors **not watched**; success not watched |
| Live check | 200 ✓ |
| Leaves the code | database: sqlmodel |

### 5. Delete an item

Deletes an item, but only for its owner or an admin. *(model)*

| | |
|---|---|
| Where | `DELETE /api/v1/items/{id}` at `backend/app/api/routes/items.py:99` |
| Tests | 1 of 1 functions reached by a test; 1 end-to-end test |
| Failures | 2 ways to fail; all reported; 2 expected (4xx) |
| Success signal | **none** |
| Alerts | errors **not watched**; success not watched |
| Leaves the code | database: sqlmodel |

## Every entry point

| Entry point | Tests | Unreported failures | Success | Live |
|---|---|---|---|---|
| `POST /api/v1/users/signup` (step 1) | 4/4 + e2e | — | none | — |
| `POST /api/v1/login/access-token` (step 2) | 5/5 + e2e | — | none | — |
| `POST /api/v1/items/` (step 3) | 1/1 + e2e | — | none | — |
| `GET /api/v1/items/` (step 4) | 1/1 + e2e | — | none | 200 ✓ |
| `DELETE /api/v1/items/{id}` (step 5) | 1/1 + e2e | — | none | — |
| `DELETE /api/v1/users/{user_id}` | 1/1 + e2e | — | none | — |
| `DELETE /api/v1/users/me` | 1/1 + e2e | — | none | — |
| `GET /api/v1/users/` | 1/1 + e2e | — | none | 200 ✓ |
| `GET /api/v1/items/{id}` | 1/1 + e2e | — | none | 200 ✓ |
| `GET /api/v1/users/{user_id}` | 1/1 + e2e | — | none | 200 ✓ |
| `GET /api/v1/utils/health-check/` | 0/1 | — | none | 200 ✓ |
| `GET /api/v1/users/me` | 1/1 + e2e | — | none | 200 ✓ |
| `PATCH /api/v1/users/{user_id}` | 4/4 + e2e | — | none | — |
| `PATCH /api/v1/users/me` | 2/2 + e2e | — | none | — |
| `PATCH /api/v1/users/me/password` | 3/3 + e2e | — | none | — |
| `POST /api/v1/users/` | 7/7 + e2e | — | log | — |
| `POST /api/v1/login/test-token` | 1/1 + e2e | — | none | — |
| `POST /api/v1/password-recovery-html-content/{email}` | 2/5 | — | none | — |
| `POST /api/v1/password-recovery/{email}` | 6/6 + e2e | — | log | — |
| `POST /api/v1/reset-password/` | 5/5 + e2e | — | none | — |
| `POST /api/v1/utils/test-email/` | 0/4 | — | log | — |
| `POST /api/v1/private/users/` | 2/2 + e2e | — | none | — |
| `PUT /api/v1/items/{id}` | 1/1 + e2e | — | none | — |
| `__main__` | 2/4 | — | log | — |

## How it's run

| | Status | Detail |
|---|---|---|
| Health check | ✓ found | GET /api/v1/utils/health-check/<br>`backend/app/api/routes/utils.py:29` |
| Error tracking | ✓ found | sentry in the dependencies |
| Tracing | ✗ missing | No tracing library (OpenTelemetry, Datadog, New Relic…): a slow request can't be followed across services. |
| Metrics | ✗ missing | No metrics or product events emitted in code. |
| Alerts | ✗ missing | No alert rules in the repo and none synced from monitoring tools (cis alerts sync). |
| Feature flags | ✗ missing | No feature-flag library: turning a feature off means a deploy. |
| Rate limiting | ✗ missing | No rate limiting in the dependencies or the code: sign-in and other public endpoints can be hammered. |
| Migrations | ✓ found | 5 Alembic migrations, each with a downgrade |
| CI | ✓ found | 15 pipeline files, 2 running tests<br>`.github/workflows/playwright.yml`, `.github/workflows/test-backend.yml` |
| Deploy config | ✓ found | Dockerfile, compose.deploy.yml, compose.override.yml, compose.yml, Dockerfile.playwright<br>`backend/Dockerfile`, `compose.deploy.yml`, `compose.override.yml` |
| Runbooks and owners | ✗ missing | No runbooks or CODEOWNERS in the repo. |
| Load tests | ✗ missing | No load tests (k6, Locust, Artillery…): capacity at launch is unknown. |
| Default secrets | ◐ partly | 3 secrets with a placeholder value committed (changethis, secret…); the app refuses to start with them outside development<br>`.env:6`, `.env:8`, `.env:17`, `backend/app/core/config.py:69` |

## External dependencies

What the entry points reach outside the code (read from their flows).

| Dependency | Entry points |
|---|---|
| database: sqlmodel | 20 |
| database | 1 |

## Open questions for the owner

The code can't answer these. What it suggests is in italics.

- [ ] **Capacity:** What traffic is expected at launch and at peak, and what has the app been tested at?<br>*no load tests in the repo*
- [ ] **Rollback:** How is a bad release undone, and how long does it take? Can the database change be undone too?<br>*deployed with Dockerfile, compose; Alembic migrations have downgrades*
- [ ] **On-call:** Who is paged when something breaks, and what do they look at first?<br>*no alert rules found; no runbooks in the repo*
- [ ] **Dependencies:** What happens when each dependency is slow or down (database: sqlmodel, database)? Are there timeouts, retries and a fallback?<br>*2 external dependencies reached from entry points*
- [ ] **Data:** Is data backed up, has a restore been tested, and how long is personal data kept?<br>*the flows write to a database*
- [ ] **Rollout:** Is the launch gradual (a flag, a percentage, a beta group), and what would make you stop it?<br>*no feature-flag library found*
- [ ] **Security:** Has access control been reviewed for every endpoint that changes data?<br>*0 endpoints lack a guard their siblings have*
- [ ] **Configuration:** Does production set every secret and setting, and does the app refuse to start without them?<br>*3 placeholder secrets committed*

## How this was checked

- **Verdict:** not ready if any risk is high (a failure on the main journey that nothing reports, a server error on a live check, placeholder secrets nothing checks, no error tracking or alerts at all); ready with risks if any is medium; otherwise ready.
- **Failures** are the throws and error returns on each entry's flow, three calls deep; "reported" means logged at error level, sent to an error tracker, or caught by a framework handler that does. 4xx answers are expected, not alerts.
- **Edge cases** (races, missing guards, state left set) are candidates found by checks tuned on open-source repos; each needs a reader's confirmation.
- **Not checked:** performance, infrastructure outside the repo, third-party services' own reliability, and anything a test can't see without running the app.
