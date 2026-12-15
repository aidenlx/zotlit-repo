# @zotlit/search-tokenizer

## Files

- `src/unicode.rs` and `build.rs` — folding, the rule of Zotero's `normalizeForSearch` (Zotero 10 item search): compatibility decomposition (NFKD), removal of the combining marks U+0300 to U+036F, lower case, the letter map `src/letters.json` (ø → o, ß → ss and others; Zotero's map plus ħ → h), which `build.rs` and `searchFold` of `@zotlit/shared/search-fold` both read, then canonical composition (NFC), so kana voicing and Hangul syllables stay whole.
- `electron.json` — what the minimum Electron of ZotLit (`obsidian.minElectronVersion` in `apps/obsidian/package.json`) needs on Linux and Windows. When the minimum rises, run `node scripts/electron-facts.ts --version <version> --work <empty folder> --out electron.json` and review the diff.

## Version

Show each change of the tokens or the record rules in a smoke string of `fixtures/smoke.json`: `scripts/index-version.test.ts` then asks for a new `VERSION` in `src/lib.rs`. An index stores the version it was built with, and a difference rebuilds it.

## Build

Linux needs `libgcc_s.so.1` for `_Unwind_Resume` of the prebuilt `alloc`; Electron needs it too.

A build of one commit gives the same bytes each time on one runner image. Another machine's SDK and C compiler can give other bytes: CI gives the bytes that ship.
