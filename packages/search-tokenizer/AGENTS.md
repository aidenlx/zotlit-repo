# @zotlit/search-tokenizer

## Files

- `src/unicode.rs` and `build.rs` — folding, the rule of Zotero's `normalizeForSearch` (Zotero 10 item search): compatibility decomposition (NFKD), removal of the combining marks U+0300 to U+036F, lower case, the letter map `LETTERS` in `src/unicode.rs` (ø → o, ß → ss and others; Zotero's map plus ħ → h), then canonical composition (NFC), so kana voicing and Hangul syllables stay whole.
- `electron.json` — what the minimum Electron of ZotLit (`obsidian.minElectronVersion` in `apps/obsidian/package.json`) needs on Linux and Windows. When the minimum rises, run `node scripts/electron-facts.ts --version <version> --work <empty folder> --out electron.json` and review the diff.
- `libraries/` (not in git) — the Tokenizer Build of the tree: seven binaries, `SHA256SUMS`, `SOURCE_DIGEST`, `RUN` and `REVISION` or `LOCAL`. `mise run init` and the task `libraries` (inputs: `SOURCE_FILES`) get it with `node scripts/tokenizer-build.ts`. Each task that reads the binaries depends on it, with `libraries/**` as a `jit` input. Its reader `treeBuild` places the cached copy of this digest or refuses another.

## Version

Raise `VERSION` in `src/lib.rs` when the tokens or the record rules change. An index stores the version it was built with, and a difference rebuilds it.

## Build

Linux needs `libgcc_s.so.1` for `_Unwind_Resume` of the prebuilt `alloc`; Electron needs it too.

A build of one commit gives the same bytes each time on one runner image. Another machine's SDK and C compiler can give other bytes: CI gives the bytes that ship.
