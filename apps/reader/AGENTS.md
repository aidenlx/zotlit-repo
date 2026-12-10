# @zotlit/reader

The app is a thin host: it composes feature values and holds no feature code. The reader lives in `@zotlit/reader-feature`, the engine and the view in `@zotlit/pdf-reader`.

## Build

- The build resolves with browser conditions, so the built `main.js` requires only `obsidian`. Check it with `rg -o 'require\("[^"]+"\)' dist/main.js | sort -u`.
