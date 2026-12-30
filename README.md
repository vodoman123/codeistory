# codeistory

**Say what you want, see what you got, and agree on that instead of on code.**

Coding agents change more than anyone can read. codeistory shows each change as what it means for the people who use it:
which rules are new, how the screens look before and after, and what the API answers. You agree, or say what's wrong, and
your agent works from what you said.

![A changed rule, "An order can be cancelled until it ships", with the order page before and after it, and Agree and Not this buttons under each](docs/images/this-change.png)

*One change, on its page: the rule that was reworded, what it does to the screen, and your answer.*

## Get started

In Claude Code:

```text
/plugin install codeistory --marketplace vodoman123/codeistory
```

Or in a terminal, from your project's folder:

```sh
npx -y github:vodoman123/codeistory index    # read the code
npx -y github:vodoman123/codeistory serve    # open it in your browser
```

You need Node 22.18 or later. It reads Python, TypeScript, JavaScript, Swift and Kotlin.

## How it works

1. **Write down what it should do.** `/codeistory:new` starts from your description, and `/codeistory:reqs` drafts the
   rules from code you already have. They're short files in your project. Nothing counts as agreed until a person says so.
2. **Let your agent build it.** `/codeistory:build` changes the code and writes a test for each rule.
3. **Look at what came out.** Run `cis serve` and open **This change**. What nobody asked for has a heading of its own.
4. **Agree, or send it back.** Your words become the agent's next instruction. When it's done, it comes back to you, with
   the screen as it was beside the screen as it is.

An agent can't agree for you. And if it changes a test that guards something you agreed to, the page says so.

## What else you can do

| You want to | Ask Claude | Or run |
|---|---|---|
| See what a change does to the screens | usually does it by itself, or `/codeistory:before-after` | `cis before-after` |
| Click through what people do, and see where a change breaks it | `/codeistory:journeys` | `cis journeys` |
| Know where to look in a pull request | `/codeistory:review` | `cis card` |
| Find bugs, each proved by a failing test | `/codeistory:hunt` | `cis hunt` |
| See how a feature runs, step by step | "how does checkout work?" | `cis view` |
| Know if a test would notice a mistake | "would a test catch this?" | `cis noticed <function>` |

`cis` is the short name of the command once it's [installed](docs/developing.md). Until then, put
`npx -y github:vodoman123/codeistory` in its place.

## What to know first

- **It's early.** So far AI agents have played the person who approves the work. We haven't tested it with real people yet.
- **It has no server and no AI bill of its own.** The map is a file in your project, and the AI work runs in your own
  Claude Code session.
- **What a model says is checked.** Every claim has to cite lines, and codeistory checks the citation before keeping it.
  The one exception is the [plain-words note](docs/requirements.md#the-change-in-plain-words) on a change: it's marked as
  written by AI, and what it was written from is below it.
- **Screenshots of web apps need [Playwright](https://playwright.dev)** in your project. Phone and TV apps use the
  pictures their own UI tests save.

## Read more

- [Agreeing on what it should do](docs/requirements.md), and the page for a change
- [Using it in Claude Code](docs/claude-code.md)
- [Every command](docs/commands.md)
- [Screenshots, and before and after](docs/screens.md)
- [What a change does to the API](docs/api.md)
- [On every pull request](docs/pull-requests.md), with the GitHub Action
- [Finding bugs and gaps](docs/finding-bugs.md)
- [The code map](docs/code-map.md)
- [Launch readiness](docs/launch.md)
- [Does it work?](docs/BACKTEST.md) What we measured, including what didn't hold up
- [Working on codeistory](docs/developing.md), and [what's next](https://github.com/vodoman123/codeistory/issues)

## License

[Apache-2.0](LICENSE)
