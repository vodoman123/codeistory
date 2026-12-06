# Trial runs on real products

Small repos and libraries don't exercise what codeistory is for. These trials run it on real products, record
what it got wrong, and what it found. Findings are candidates until a test proves them; nothing is filed
upstream from here.

## Documenso (documenso/documenso at c1ab97e72, 2026-12-03)

Open-source document signing: a React Router 7 web app (remix-flat-routes), tRPC procedures, and the logic in a
shared `@documenso/lib` package. 2,461 files, 5,245 functions, 2,537 commits on the main line.

**Cost:** `cis index --history` 61 s for the index plus 37 s for the change map, 676 MB peak. `cis edges` 14 s.
`cis view` 24 s, an 8.2 MB page that loads in 0.4 s; search in the page answers in about 0.15 s, `cis search`
in 0.07 s.

### What it got wrong, and what changed

| Gap | Effect | Fix |
|---|---|---|
| tRPC procedures weren't entry points | the API's 302 procedures showed up only as "library functions" | `.query()`/`.mutation()` on a procedure chain is an entry ("mutation signFieldWithToken"), as a variable or inside a router object |
| Remix / React Router file routes weren't known | no page routes; worse, every component under `app/` counted as a screen (Next.js rule) | each app's framework comes from its dependencies; Remix `app/routes` files are screens, with their loader (GET) and action (POST); Next.js counts only `page.tsx`/`route.ts` |
| flows stopped at other workspace packages | every procedure looked like a thin wrapper: the logic is in `@documenso/lib` | flows follow the repo's own packages, tagged with the package name; depth and budget still bound them |
| the page kept the first 60 entries per app | 2 of the 4 critical-path steps had no chart to open | entries on the critical path or with a chart are always kept |
| races: "status check then update" and "check one table, create in another" | 26 candidates, most noise | a duplicate needs an "already exists" check on the same table it creates in (ORM model name); a status check then a change of that status is its own kind |
| state left set: success paths that leave a flag on to redirect | 7 candidates, 6 noise | undone only in a `catch` means success keeps it on deliberately; awaits inside a `catch` aren't a new failure path; setters count only when named like temporary state |
| an index from an older codeistory read as empty | `cis edges` said "no races" after an upgrade | read commands refuse an index from another version and say to run `cis index` |

### Candidates

- **`acceptOrganisationInvitation`** (`packages/lib/server-only/organisation/accept-organisation-invitation.ts`):
  flagged as a status check then a change. The larger risk is in billing: two invites to the same organisation
  accepted at once both compute `newMemberCount = members.length + 1` from the same stale list, both pass
  the seat cap, and both sync the same seat count to Stripe, so the organisation can exceed its cap and be
  billed one seat short. Needs a concurrency test against Stripe's test mode.
- **`createUser`**, **`createAdminUser`**, **`createEmailDomain`**: check "exists?", then create. The columns
  are unique, so a concurrent duplicate fails as a database error instead of `ALREADY_EXISTS`.
- **`MultiSelect.doSearch`** (`packages/ui/primitives/multiselect.tsx`): sets `isLoading`, awaits
  `onSearch`, then clears it; if the search fails, the spinner never stops, in every searchable multi-select.
- **`updateRecipient`** (admin): a "signed?" check, then an update; an admin edit racing a signature.

### Drawn

The tRPC package's critical path (upload → send → a recipient fills in fields → they finish signing) and
charts for its four procedures. The signing chart goes into `@documenso/lib`'s `signFieldWithToken` and shows
all ten of its checks: document gone, recipient gone, older document format, deleted, not pending, already
signed, field already filled, field with no recipient, an assistant signing someone else's signature, and
dates filled in automatically, before the field is locked and saved.

### Still missing

- Search ranks UI click handlers above the server function doing the work until models have summarised the
  code; at 5,000 functions that's the main thing between a name search and a meaning search.
- The page is 8 MB; flows for 321 entries are embedded up front. Loading flows on demand would cut it.
- The journey covers the tRPC package; a cross-app journey (web screen → procedure → lib) isn't drawn yet.

### Does the index make AI cheaper? (measured, 2026-12-05)

Five questions about Documenso, each answered by two fresh agents with the same instructions: one with grep,
glob, read and git only, one also with the `cis` CLI. Graded against answers worked out beforehand.

| Question | grep only (tokens, calls, time) | with codeistory | Answers |
|---|---|---|---|
| Checks that reject signing a field | 43.4k, 5, 19 s | 40.4k, 5, 18 s | both complete |
| Real callers of `sendDocument`, and tests | 37.9k, 3, 15 s | 36.4k, 4, 18 s | both exact; the cis agent had to discard the index's same-name links |
| Fix commits to `completeDocumentWithToken` | 35.2k, 1, 12 s | 33.8k, 2, 10 s | both right on the latest; 13 (every `fix:` commit, `git log -L`) vs 10 (main line only) |
| Accepting an invitation, and concurrent accepts | 37.4k, 5, 18 s | 38.1k, 3, 16 s | both found the seat-count race |
| Where the document limit is enforced | 35.1k, 2, 11 s | 41.0k, 6, 25 s | both right |
| **Total** | **189.1k** | **189.7k** | 10 of 10 correct |

**No saving.** About 31k of each run is the agent's fixed starting context; the work itself was about 35k
either way. The estimate this replaced (10x fewer tokens) assumed agents read whole files; they grep for a name
and read a few lines, which is already cheap, and Documenso is well named. codeistory's flow output is verbose,
and its same-name links cost the agent a check. These questions all named their target, grep's best case;
open-ended tasks ("what's risky in this PR?", "find a bug in billing") are untested. Without being asked,
`cis edges` flagged the invitation race in 14 s and no model tokens. Both agents found it only because the
question pointed at it.

Follow-ups: say in `cis history` that fixes are counted on the main line; drop same-name links when the
caller's imports point elsewhere; terser flow output for agents.

## Saleor (saleor/saleor at f2f4d44476, 2026-12-04)

E-commerce backend: Django, Graphene (GraphQL), Celery. 4,390 Python files, 7,892 functions, 7,074 commits on
the main line.

**Cost:** `cis index --history` 336 s (most of it `git blame` per file) plus 268 s for the change map, 1.4 GB
peak; `cis edges` 10 s; `cis readiness` over 438 entries about a minute.

| Gap | Effect | Fix |
|---|---|---|
| Graphene wasn't known | 40 entry points, all Celery jobs; the GraphQL API invisible | a class with a `…Mutation` base is `mutation <camelName>` at its `perform_mutation`/`mutate`; `resolve_<field>` on a `…Query/Queries` ObjectType is `query <field>`: 337 operations, each linked to its method |
| `transaction.atomic()` counted as race protection | real races hidden; Prisma's `$transaction` the same | only locks count (`select_for_update`, lock helpers, upserts, `F()` expressions, serializable) |
| a lock taken by a caller was invisible | `_create_order` (check for an order, then create one) flagged though every path holds the checkout row lock two calls up | a candidate is dropped when every call path, up to three callers up, holds a lock |
| Django state changes (`order.status = …; order.save()`) | missed after a status check | counted as a status change |
| the race check parsed every function | 55 s | functions that don't read and write storage are skipped by a text check first: 10 s |

### Findings

- **No races** after the fixes: every checkout path takes `select_for_update` on the checkout row. A credible
  "nothing found", not a blind spot: the check now sees caller locks.
- **Readiness:** Sentry is set up for unhandled errors. 820 failure paths across 438 entries, 282 expected, 7
  handled without any signal. One is a deliberate recovery worth a signal: when deallocating stock fails,
  `decrease_allocations` (`saleor/warehouse/management.py:577`) resets those allocations to zero with no log or
  metric, so an inventory inconsistency is repaired silently and nobody learns how often it happens.
- Only 4 of 438 entries emit a metric or event on success.
- On Documenso, treating transactions as unprotected surfaced one more candidate, `verifyEmail` (a "completed?"
  check, then the update), which is idempotent and harmless.

### Still missing

- Indexing large Python repos is slow: `git blame` file by file is most of the 336 s.

### Sibling guards (#45)

`cis edges` now also lists endpoints missing a guard most of their siblings have.

| Repo | First run | After fixes | Credible |
|---|---|---|---|
| Documenso | 40 | 4 | 0: an OIDC callback, 2FA setup and the signing page each authenticate differently from their siblings on purpose |
| Saleor | 37 | 9 | 2 |

Fixes from reading the candidates:
- a refusal (401/403) and the procedure base were compared as if every endpoint must have the same ones;
- endpoints that check a token from the request were flagged for lacking a login;
- a different permission of the same kind (MANAGE_GIFT_CARD where siblings need MANAGE_SETTINGS) was taken as missing;
- checks reached through `super()` in a base class were invisible;
- Python's `isinstance`/`hasattr` and exception classes (`PermissionDenied`) were taken as checks;
- abstract Graphene base classes (`class Meta: abstract = True`) were taken as mutations: 337 GraphQL operations became 324.

**Saleor finding (candidate, not reported upstream):** `orderGrantRefundCreate` and `orderGrantRefundUpdate`
don't call `check_channel_permissions`, which 17 of the 19 order mutations do, including `orderRefund`,
`orderCapture`, `paymentRefund` and `transactionRequestRefundForGrantedRefund`. Staff with MANAGE_ORDERS but
access to only some channels could grant a refund on another channel's order, which changes its charge
status. Paying the refund out still goes through a mutation that checks. No grant-refund test covers
restricted channel access. The channel check arrived in April 2023 (#10423); the grant-refund mutations had
been added the month before.

The other Saleor candidates: 3 public by design (accountRegister, confirmAccount, appTokenVerify), 1
storefront-facing (deliveryOptionsCalculate), 2 that check permissions in code under another name
(attributeBulkCreate/Update), and draftOrderUpdate.
