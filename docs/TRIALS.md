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
