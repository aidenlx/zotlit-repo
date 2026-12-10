# @zotlit/reader

The app is a thin host: it composes feature values and holds no feature code. The reader lives in `@zotlit/reader-feature`, the engine and the view in `@zotlit/pdf-reader`.

## Build

- The build resolves with browser conditions, so the built `main.js` requires only `obsidian`. Check it with `rg -o 'require\("[^"]+"\)' dist/main.js | sort -u`.
- The Messages come from `@zotlit/reader-messages`, the Reader's subset, which `packages/reader-messages/scripts/language-pack-options.ts` names. The build compiles that folder at build start, and both the build and Vitest resolve `@zotlit/plugin-messages/*` to it. A Message outside the subset fails the build with `IMPORT_IS_UNDEFINED`: add its prefix or bundle ID to that file.
