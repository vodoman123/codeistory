---
name: journeys
description: Set up click-through journeys for an app that already exists - pick the few things people do that matter most, make safe demo data, and picture each step, so a person can say what's right and later changes show before and after at every step. Use when the user brings an existing project to codeistory, asks for integration or end-to-end tests with screenshots, or a journey stopped because a step is done another way now.
argument-hint: "[what people do]"
---

A person agrees on what they can see, so show them their app being used: three to five journeys, a picture at each step.
Afterwards every change replays them. You set this up; saying a journey is right is theirs to do, never yours.

`cis` below is `npx -y github:vodoman123/codeistory` when it isn't installed.

## 1. See what's there

Run `cis journeys`. With none yet it lists the app's UI tests, the pictures they saved, demo data, screens, and the
settings that reach outside this computer. Then read the README, the first screen and the menu.

Use what exists before making anything. UI tests already say what matters and how to get there: take their steps. For an
iPhone, Apple TV or Android app, or tests that already save pictures, read those in (`cis shots --from <folder or
.xcresult>`) and name them in steps (`"picture": "2-pick-a-game"`); run those tests only if the pictures are missing.

## 2. Pick three to five

What the app is for, then what would hurt most if it broke: getting in, the main thing people do, paying, the thing they
do every day. Leave out settings and rare pages. Tell the user which you picked in one line each, and carry on.

## 3. Make it safe

Never click through an app that's connected to something real. For each setting it lists:

- **a database:** a local one, filled by a seed script. Write one if there's none: a few people and things with ordinary
  names and fixed dates, never copied from real data. Put it in `start`, so that every run begins with the same:
  `"npm run seed && npm run dev -- --port {port}"`.
- **a service** (sign-in, payments, email): its emulator or a local stand-in, or `""` when the app runs without it.
- **neither works:** stop and ask the user, naming the service and what clicking through would do there. Only they can say
  one is safe as it is; then it goes under `"allowed"`. Don't put anything there on your own.

Also look for addresses written in the server's code: those can't be seen by the check. If you can't tell whether
something is real, treat it as real and ask.

Changing how the app itself works to make this possible (another sign-in for demos, say) needs the user's yes first.

## 4. Write the steps

In `codeistory.shots.json`, under `"journeys"` (every key is in codeistory's docs/screens.md, Journeys):

```json
"Order a plant": { "size": "phone", "steps": [
  { "say": "Open the shop", "open": "/" },
  { "say": "Place the order", "click": "Order", "see": "Thank you" } ] }
```

`say` is what a person does, in their words, short: "Pick a fern", not "Click .btn-primary". End where they have what they
came for, and give that step a `see`. Use `"$NAME"` for a password, never the value.

In a project started with `cis new`, use the names in `reqs/journeys.json`, and say which requirement a step shows:
`"for": "R-004"`.

You needn't know a page beforehand: write the steps you're sure of and run `cis journeys "Order a plant"`. Where it stops
it lists what can be pressed there.

## 5. Look at every picture

Open each one it names (Read tool). Is it the step it says, with believable data, nothing broken, nothing cut off? "Came
out differently the second time" has to be put right, or later changes can't be told from chance: put the data back in
`start`, or fix what the server makes up. If the app looks at what day it is, name one with `"compare": { "today":
"2027-03-01" }`, or the journey stops working when its dates have passed. Something that looks wrong in the app itself isn't yours to hide: tell the user.

## 6. Hand it over

Adding steps to a journey somebody agreed to asks them again, with the new ones marked. Say which journeys there are, which screens none of them reaches (it lists them), and what you left out for safety. Then:
`cis serve`, **Journeys**, and say whether each is right. What they send back is on `cis todo` for you.

## When a change stops a journey

`cis before-after` says where. If the app is meant to work that way now, change the step in the same branch. If people
should still get through, it's a bug: fix the app, not the step. Never take a step or a journey out to make it pass.
