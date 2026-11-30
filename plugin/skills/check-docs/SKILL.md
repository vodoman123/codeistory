---
name: check-docs
description: Check the docs codeistory flags as possibly stale against the code they describe - report only real contradictions, each quoting both the doc and the code, which codeistory verifies.
argument-hint: "[--limit N]"
---

`cis docs` flags docs written before the code they describe last changed. That says *may be* stale. Your job is to
read each one and say whether what it claims still holds. Use the `codeistory` MCP tools.

1. Call `index`, then `pending_inferences` with `kind: "doc"` (`limit` 10, or `--limit`). Each item has the doc
   text and the function's code, both with line numbers.
2. For each item, list the doc's concrete claims (values, behaviour, parameters, return values, errors, order of
   steps) and check each one against the code.
3. Record one verdict per item with `record_inference`, `kind: "doc"`, the item's `target`:
   - **"Contradicts: …"** when a claim is now wrong: what the doc says and what the code does. Cite the doc line
     with a `quote` of the claim **and** the code line with a `quote` of what contradicts it.
   - **"Consistent: …"** when every claim holds. Cite the doc line with a quote.
   Wording you'd merely improve isn't a contradiction.
4. If a record is rejected, fix the citation (quotes must appear in those lines) or drop the claim.

Finish with the contradictions you found, most misleading first, each with both locations, and how many docs you
checked and found consistent. Suggest the fixes; don't edit the docs unless the user asks.
