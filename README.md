# codeistory

**See how your code works, what a change does to it, and what your tests would miss.**

codeistory maps every function in your project: what calls it, which tests reach it, how often it's been fixed.
You get pictures of it. Your coding agent gets the same facts before it edits.

![The pricing page before and after a change, side by side, with a red line around what changed](docs/images/before-after.png)

*Change a screen, and Claude is told to show you before and after without being asked.*

## Get started

In Claude Code:

```text
/plugin install codeistory --marketplace vodoman123/codeistory
```

Or in a terminal, from your project's folder:

```sh
npx -y github:vodoman123/codeistory index    # read the code
npx -y github:vodoman123/codeistory view     # open the map
```

You need Node 22.18 or later. It reads Python, TypeScript, JavaScript, Swift and Kotlin.

## What you can do

| You want to | Ask Claude | Or run |
|---|---|---|
| See what a change does to the screens | usually does it by itself, or `/codeistory:before-after` | `cis before-after` |
| Know where to look in a pull request | `/codeistory:review` | `cis card` |
| Find bugs, each proved by a failing test | `/codeistory:hunt` | `cis hunt` |
| See how a feature runs, step by step | "how does checkout work?" | `cis view` |
| Know if a test would notice a mistake | "would a test catch this?" | `cis noticed <function>` |
| Agree on what the app should do, and keep proof | `/codeistory:reqs` | `cis serve` |

`cis` is the short name of the command once it's [installed](docs/developing.md). Until then, put
`npx -y github:vodoman123/codeistory` in its place.

![The code map: a list of commands on the left, and a flowchart of one of them with its tests and ways to fail](docs/images/code-map.png)

## What to know first

- **It has no server and no AI bill of its own.** The map is a file in your project, and the AI work runs in your own
  Claude Code session.
- **What a model says is checked.** Every claim has to cite lines, and codeistory checks the citation before keeping it.
- **Screenshots of web apps need [Playwright](https://playwright.dev)** in your project. Phone and TV apps use the
  pictures their own UI tests save.

## Read more

- [Using it in Claude Code](docs/claude-code.md)
- [Every command](docs/commands.md)
- [Screenshots, and before and after](docs/screens.md)
- [What a change does to the API](docs/api.md)
- [On every pull request](docs/pull-requests.md), with the GitHub Action
- [Finding bugs and gaps](docs/finding-bugs.md)
- [The code map](docs/code-map.md)
- [Requirements](docs/requirements.md)
- [Launch readiness](docs/launch.md)
- [Does it work?](docs/BACKTEST.md) What we measured, including what didn't hold up
- [Working on codeistory](docs/developing.md), and [what's next](https://github.com/vodoman123/codeistory/issues)

## License

[Apache-2.0](LICENSE)
