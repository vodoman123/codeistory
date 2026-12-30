# Screenshots, and before and after

Pictures of your app, and of what a change does to it.

[Back to the front page](../README.md)

## Before and after

![The pricing page before and after a change, side by side, with a red line around what changed](images/before-after.png)

`cis before-after` shows what a change does to the screens. It runs the app as it was (where this branch left the
default branch) and as it is now, in two copies, photographs every screen the same way, and makes one side-by-side
picture of each screen that looks different, with a line around what changed. `.codeistory/before-after/index.html`
has them all in one file. Your folder, index and running app aren't touched.

```sh
cis before-after                       # this branch and uncommitted work, vs the default branch (on it: vs what was last agreed)
cis before-after main..feature         # or any range
cis before-after --screen /pricing     # only some screens
```

`codeistory.shots.json` says how to run the app. For a web app, a command that listens on `{port}`:

```json
{ "apps": { "web": "http://localhost:3000" }, "compare": { "start": "npm run dev -- --port {port}" } }
```

`"cwd"` is the folder to run it in, `"app"` picks one of several, and `"install"` (such as `"npm ci"`) runs for the
older version when the lock file changed. `login` and `params` work as they do for `cis shots`. Installed packages and
`.env` files are copied along, and the copies are deleted at the end. The app talks to the same backend and database
as when you run it yourself.

For an iPhone, Apple TV or Android app, or anything whose own tests save pictures, a command and where it puts them:

```json
{ "compare": { "run": "xcodebuild test -scheme App -destination 'platform=iOS Simulator,name=iPhone 17' -resultBundlePath shots.xcresult", "images": "shots.xcresult" } }
```

Pictures are matched by name. `"ignoreTop"` leaves out a strip at the top, in pixels, for a status bar with a clock.

A web app's two versions are each photographed twice. Where two takes of the same version differ, something moves by
itself. If the screen moved before the change too, that part isn't counted, and neither is anything else that's different
right beside it on the same line; the result names the screens it left something out of. If only the new version moves,
the screen counts as changed, so that a person sees it. With UI tests, only the new version is run twice. Web pages also have their animations off
and their clock stopped. If your UI tests are slow, `"once": true` skips the second take, but then whatever moves or is
random shows as a change.

Demo data makes screens look different too. When `start` runs a script before the app (`npm run seed && npm run dev -- …`)
and this branch changed that script, the new version is run once more with the script as it was, for the screens that look
different. One that then looks as it did before is marked **Demo data** and comes last; on the others, what's only there
with the new data is listed apart. A new feature may show only with the new data, so these still wait for an answer.
`"data": ["fixtures/demo.json"]` names other files to put back; `"data": []` turns it off. If the new version can't run
with the old data, the result says so.

The version before stays the same while you work on a branch, so its pictures are used again for an hour, unless its
configuration, packages or `.env` files changed. The result says so; `cis before-after --fresh` takes them again, and so
does **Take the pictures** on the page. Use it when the data the app shows has changed since.

"Looks the same when opened" is as far as it goes: a web page is opened and photographed, so something that only shows
after a click isn't seen. A page that answers with an error is "couldn't compare", even when both sides show the same
error.

The pictures are also on the **This change** page of `cis serve`, to [agree to or send back](requirements.md#one-page-for-a-change).

In Claude Code, the plugin does this on its own after a change you could see.

## Screenshots

`cis shots` takes a screenshot of every page and calls every GET route of a running app, so the page shows the
product next to its code. `cis shots --init` writes `codeistory.shots.json` with each app's local address
guessed; add how to log in if pages need a session:

```json
{
  "apps": { "frontend": "http://localhost:5173", "app": "http://localhost:8000" },
  "login": { "app": "frontend", "path": "/login", "fields": { "Email": "$ADMIN_EMAIL", "Password": "$ADMIN_PASSWORD" }, "submit": "Log In" },
  "api": { "auth": { "request": "POST /api/v1/login/access-token", "form": { "username": "$ADMIN_EMAIL", "password": "$ADMIN_PASSWORD" }, "token": "access_token" } }
}
```

- **Pages** open in Chromium through Playwright (the repo's own install, or `CIS_PLAYWRIGHT`), logged out
  first so sign-in and sign-up pages look like themselves; pages that send a visitor to sign in are taken
  again after logging in. Each keeps its HTTP status, title, where it ended up and console errors. The same
  steps are written as a Playwright test (`.codeistory/shots/screens.spec.ts`) to copy into your tests and run
  in CI, where it fails on a broken page or a console error.
- **API routes** are called with GET only: `{id}` and `:id` come from `params` in the config or from an
  earlier list response (`/items/{id}` takes an id from `/items/`). POST, PUT, PATCH and DELETE change data,
  so they're called only when listed under `requests` with their body. GETs that look like logging out or
  deleting are skipped. Values under secret-looking keys and bearer tokens are redacted before a response is
  kept.
- `"$NAME"` reads an environment variable, so the config holds no secrets. Only local addresses are contacted
  unless `--allow-remote`. Everything stays in `.codeistory/shots` (ignored by git).

What people call a screen, one used on a phone, and one that looks different depending on what's in it go under `screens`:

```json
{ "screens": { "/orders/[id]": { "name": "The order", "size": "phone", "states": { "refused": { "id": "7" }, "just paid": { "id": "9", "?thanks": "1" } } } } }
```

`name` is what This change calls it, with the address beside it: whoever agrees to a screen shouldn't have to read `[id]`.

`size` is `"phone"` (390 by 844) or a width and height such as `"820x1180"`; without it a screen is 1280 by 800. Each
state is a name and the `params` that show it; one that starts with `?` is added to the end of the address. It gets its own picture, in `cis shots` and before and after, where it's
called `/orders/[id] · refused` and takes its own answer. A requirement still names just the screen.

On the full-stack FastAPI template: all 8 pages captured (4 signed in), all 6 GET routes answered, with ids
filled from list responses.

**Screenshots your UI tests already saved** (XCUITest, Android/Compose tests, Playwright, Maestro): no browser
or dev server needed, which is the only way for a SwiftUI or Compose app.

```sh
cis shots --from build/screenshots              # a folder of PNG/JPEG files, searched recursively
cis shots --from build/UITests.xcresult         # an Xcode result bundle: XCUITest attachments, each with its test
```

Each file is attached to the screen it shows, the newest copy of a name first, copied (never moved) into
`.codeistory/shots`; the screen's section shows them beside its flow, with the test that took each one. Matching
never guesses: a file attaches when its name starts with one screen's name after platform words and numbers
(`shop_locked.png` → Shop, `android-1-room.png` → Room), or, when the name says nothing, when its folder or the
XCTest class that took it does (`ShopTests` → Shop). A clear platform word (ios, iphone, ipad, tvos, android)
keeps it to that platform's screens; "phone" or "web" doesn't count, since it could be another surface. The rest
is listed in groups, with the line that attaches each group:

```json
{ "map": { "M~Mobile~Room~*": "Room", "android-tv-*-home*": "Home tv", "home-2*": "Home @ android" } }
```

(`@ <path part>` picks between screens of one name on two platforms.) Test results come the same way:
`cis reqs verify --junit` takes an `.xcresult` for XCTest pass/fail, and Gradle's JUnit XML
(`build/test-results/**/*.xml`) as it is, so criteria linked to Swift or Kotlin tests become verified or failing.

## Journeys

A screen that's opened shows nothing of what comes after a click. A journey is what a person does from start to finish:
each step is a sentence, what to click or type, and a picture. `cis journeys` clicks through them in a copy of the app;
you say on the page (`cis serve`, then **Journeys**) whether each is right. From then on `cis before-after` clicks through
them in the version before and the version now, and a change says which steps look different and which journey can't be
finished any more.

In Claude Code, `/codeistory:journeys` sets them up: it picks the three to five that matter most, starting from the UI
tests, pictures and demo data the project has. They're kept in `codeistory.shots.json`:

```json
{
  "compare": {
    "start": "npm run seed && npm run dev -- --port {port}",
    "env": { "DATABASE_URL": "file:./demo.db", "MAIL_KEY": "" }
  },
  "journeys": {
    "Order a plant": {
      "size": "phone",
      "steps": [
        { "say": "Open the shop", "open": "/" },
        { "say": "Pick a fern", "click": "Fern" },
        { "say": "Fill in where it goes", "fill": { "Name": "Sam", "Street": "Elm Road 1" } },
        { "say": "Place the order", "click": "Order", "see": "Thank you" }
      ]
    }
  }
}
```

| In a step | |
|---|---|
| `open` | an address in the app; the first step has one |
| `click` | what the button, link or tab says, or a CSS selector. Two things that say it is an error, not a guess |
| `fill`, `choose`, `check`, `press` | fields by their label, an option, a box to tick, a key |
| `see` | words that have to be there for the step to be done |
| `for` | the requirement it shows: `"R-004"`, or a list. Not part of what's agreed |
| `picture` | instead of all these: one your own UI tests saved, by name, for an app no browser can open. Read them in with `cis shots --from` |

`"signedIn": true` beside `"steps"` signs in first, as `"login"` says.

**The same every time.** Each run is on its own copy and start, with the browser's clock and its chance (`Math.random`)
fixed. `cis journeys` clicks through twice and names a step that came out differently. Usually the demo data isn't put
back by `start`, or the server makes something up as it goes.

**The day it is.** An app that turns down past dates, or says "in 3 days", needs to think it's the same day each time:
`"compare": { "today": "2027-03-01" }`. The browser and every Node process `start` runs begin at 10:00 UTC that day, for
`cis journeys` and `cis before-after`. A server that isn't Node, and a database's own `now()`, still have the real date.

**When one isn't right.** **Not this** needs a sentence saying what's wrong: it goes on `cis todo` for the agent. Once `cis
journeys` has run again and a step looks different, the journey comes back to be looked at, with that sentence beside it and
the step marked. The sentence stays until a person says it's right.

**They grow with the app.** Adding or changing a step asks about the journey again, says which steps are new, and leaves
the rest as you agreed to it. In a project started with `cis new` the journeys are the ones agreed before any code: whoever
builds a requirement adds its steps, with `for`. A requirement that's built, can be seen, and is in no journey is on the
**Build** tab, in `cis next`, and under "Not finished yet" on **This change**.

**Nothing real is touched.** A journey signs up, orders and deletes, so before starting codeistory reads the settings the
app would get: its `.env` files and what your shell passes on. One that reaches outside your computer (a database's
address, a service's key) stops it, by name and never by value, until it has a demo value under `"env"` or you say it's
safe under `"allowed"`. While clicking, anything a page sends to another host is stopped and listed. An address written
in the server's own code, with no setting for it, can't be seen: point it at a stand-in yourself.
