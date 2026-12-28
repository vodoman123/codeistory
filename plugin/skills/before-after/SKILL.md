---
name: before-after
description: Side-by-side before and after screenshots of what a change does to an app's screens. Use on your own, without being asked, once you've finished a change that someone could see - a page, a component, styles, layout, wording, a native screen - and before opening or describing its pull request. Also use when the user asks for before/after pictures, or what a branch changes visually.
argument-hint: "[A..B] [--screen /path]"
---

Show the person what their change looks like, instead of describing it. The command runs the app as it was (where
this branch left the default branch) and as it is now, in two copies, so nothing in their folder is touched.

Skip it, without a word, when the change can't be seen (types, tests, docs, refactors, server code with the same
output), or when you already ran it and nothing visible changed since.

## Run it

```bash
npx -y github:vodoman123/codeistory before-after
```

Use `cis before-after` instead when `cis` is installed. It takes from half a minute to a few minutes: run it in the
background if you have other work. Add `main..some-branch` for another range, and `--screen /pricing` (repeatable)
when you know which screens matter and the app has many.

## The first time: say how to run the app

If it says `codeistory.shots.json` doesn't say how, work it out from the project and write it. Don't ask the user for
what the repo can tell you.

- **A web app:** `npx -y github:vodoman123/codeistory shots --init` writes the file with each app's address. Add
  `"compare": { "start": "<its dev command, listening on {port}>" }`, such as `"npm run dev -- --port {port}"` or
  `"npx next dev -p {port}"`. In a monorepo add `"cwd"` and `"app"`. Pages behind a login need `"login"`, with
  `"$NAME"` for anything secret: ask the user to set those variables, never write the values.
- **iPhone, Apple TV, Android, or an app whose tests save pictures:** `"compare": { "run": "<the command>", "images":
  "<folder or .xcresult it saves them in>" }`. The path has to be inside the repo. On a phone, `"ignoreTop"` leaves
  out the status bar's clock (its height in pixels).
- **Neither:** say in one line that before/after pictures need a dev command or UI tests that save screenshots, and
  carry on. Don't build a test suite for this unless they ask.

The file is worth committing, so nobody has to do this again. Tell the user you added it.

## Look, then show

1. Open each picture it lists (Read tool). It has both sides in one image, with a red line around what changed.
2. Check them against what you meant to change. Something you didn't mean to change, a broken layout, or an error in
   the console is a bug you just made: fix it and run again before going on.
3. Show the user the pictures, or their paths if you can't, with a few words on each. Say which screens look the
   same only if it matters. The page it names has them all, in one file that can be sent to anyone.
4. If the repo has requirements (`reqs/`), say the same pictures are waiting for an answer on the page: `cis serve`, then
   This change. Screens it lists under "Nobody asked for this" are ones you changed without being asked: undo them, or
   say why they're there. Agreeing is the person's to do, never yours.
5. For a pull request, list the screens that changed in the description. GitHub's command line can't attach
   pictures: say the files are ready to drag in, and never upload them anywhere else.

"The same when opened" doesn't cover what shows after a click or a tap: if that's what you changed, say it wasn't
photographed. "Couldn't compare: /orders answered 500" means the page is broken or needs a session, not that it's fine.

Never say a screen looks right when you haven't opened its picture.
