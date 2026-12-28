# Working on codeistory

Install it from source, run the tests, find your way around.

[Back to the front page](../README.md)

## From source

Needs Node 22.18 or later. No native dependencies: tree-sitter runs as WebAssembly and SQLite is
built into Node.

Reads **Python, TypeScript, JavaScript, Swift and Kotlin**. `cis index` says how many files of other code it
skipped (Go, Rust, Java, …), so a repo it can only partly read doesn't look smaller than it is. Swift and
Kotlin cover iOS, tvOS, macOS and Android apps and Kotlin Multiplatform: a SwiftUI view's `body` and a type's
initializers answer to the type's name (`HomeView()`, `Room(host:)`), Xcode and Gradle test folders
(`AppTests/`, `AppUITests/`, `src/test/`, `src/jvmTest/`) count as tests, and a Swift call never links to a
Kotlin function or the reverse.

```sh
npm install
npm run build      # compiles src/ to dist/
npm link           # optional: puts `cis` and `codeistory` on your PATH
```

Without linking, run `node dist/cli.js …`, or `npm run cis -- …` to run the TypeScript source directly.

## Develop

```sh
npm test           # node:test, runs the .ts files directly
npm run typecheck
```

`src/cli.ts` is the entry point. It filters Node's experimental warnings for `node:sqlite`, then loads
`src/main.ts`. Layout: `parse.ts` (tree-sitter), `gitlog.ts`, `coverage.ts`, `owners.ts`, `store.ts` (SQLite),
`links.ts` (incremental test and call resolution), `indexer.ts` (the current code), `replay.ts` (history),
`views.ts` (map, show, history, status).
