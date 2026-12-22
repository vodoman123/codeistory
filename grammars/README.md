# Vendored grammars

`tree-sitter-swift.wasm` is the WebAssembly build from
[alex-pinkus/tree-sitter-swift](https://github.com/alex-pinkus/tree-sitter-swift) release 0.7.3 (MIT, see
`tree-sitter-swift.LICENSE`). Its npm package ships only native bindings, so the release's build is kept
here. sha256 `0258a7ef17303a8079ffe0748b3583d59656b5c3e8653fca7b6451b3e6689eb2`.

To update: `gh release download <tag> --repo alex-pinkus/tree-sitter-swift -p tree-sitter-swift.wasm`, then
run `npm test` (the grammar's node names are what `src/parse-native.ts` and `src/flow.ts` match on).
