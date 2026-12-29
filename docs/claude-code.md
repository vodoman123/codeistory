# Using it in Claude Code

The plugin: its skills, its MCP server, and how what a model says is checked.

[Back to the front page](../README.md)

codeistory ships as a Claude Code plugin: an MCP server plus skills. The AI work (summaries, branch labels,
reviews, bug hunts) runs in your own Claude Code session on your own plan. codeistory never handles a
credential and never calls a model itself.

```text
/plugin install codeistory --marketplace vodoman123/codeistory
```

(or `/plugin marketplace add vodoman123/codeistory`, then `/plugin install codeistory@codeistory`). The MCP
server starts with `npx`, which fetches and builds codeistory from GitHub the first time.

| Skill | What it does |
|---|---|
| `/codeistory:index-ai [app]` | adds plain-language summaries and branch labels to the index, most-called functions first |
| `/codeistory:review [range]` | reviews a branch from its card: lane, where to look, untested and new branches; findings cite lines |
| `/codeistory:hunt [app]` | looks for bugs in the riskiest code and reports only what a failing test proves |
| `/codeistory:reqs [app]` | drafts requirements from the code that exists (citations checked), and judges criteria against code, screenshots and API responses |
| `/codeistory:journeys` | sets up click-through journeys for an app you already have: picks the few that matter, makes safe demo data, pictures each step for you to say what's right |
| `/codeistory:before-after [range]` | side-by-side pictures of each screen a change alters. Claude also runs it on its own after a change you could see |
| `/codeistory:build <id>` | builds a requirement until every acceptance criterion is verified: plan from its flows, change the code, a test per criterion, run, capture, loop |

Claude picks a skill by itself when what you're doing matches its description, so you don't have to know their names.
Typing one always works too.

Every claim a model makes is stored with line citations, and codeistory checks them itself (the lines exist,
are inside the function, and contain any quoted text) before storing anything. A claim whose citation fails is
rejected. Inferences are keyed by the code's content hash, so they're redone only when the code changes, and
every view marks them as inferred. Without Claude Code, `cis infer pending` and `cis infer record` do the same
with any model or script (an API-key path that calls the API directly is #36).

The same MCP server (`cis mcp`) works with any MCP client, and gives coding agents the map before they edit:
`show`, `history`, `card`, `entries`, `flow`, `map`, `apps`, `status`.

Ask Claude how something works and the answer comes with a **link to the page's section on it**: the flow, the
step highlighted, and the screenshot or live response beside it. The MCP `link` tool (and `cis link <what>`)
takes a function, an entry point or a few words. A function opens the flow that reaches it: a chart box citing
its lines if a model drew one, else the entry whose calls reach it in the fewest steps (preferring entries with a
screenshot), drilled down to the function's own flow. The link points at a running `cis serve`, else at the
local page, rebuilt when the index is newer.

```text
$ cis link "team required"
file:///…/.codeistory/links/1cb85c185366.html
  opens   flow "GET /users", which reaches loadUsers() through listUsers()
  shows   its screenshot
```
