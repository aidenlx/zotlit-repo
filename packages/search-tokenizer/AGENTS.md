# @zotlit/search-tokenizer

## Files

- `src/unicode.rs` and `build.rs` — folding, the rule of Zotero's `normalizeForSearch` (Zotero 10 item search): compatibility decomposition (NFKD), removal of the combining marks U+0300 to U+036F, lower case, the letter map `src/letters.json` (ø → o, ß → ss and others; Zotero's map plus ħ → h; each typographic apostrophe → ', double quote → ", dash → - and the soft hyphen → nothing), which `build.rs` and `searchFold` of `@zotlit/shared/search-fold` both read, then one form for each group of Chinese variants (`src/chinese-variants.json`, 數 → 数), then canonical composition (NFC), so kana voicing and Hangul syllables stay whole. A key of the map is a character that NFKD and lower case keep, or the fold never reads it; `build.rs` refuses another key. The tokenizer reads the map too: a mark that folds to ', - or nothing joins two letter runs, and a mark that folds to " is a gap.
- `src/note.rs` — `zot_note_text`, the text of a note's HTML, which the index and the marks of a note read: no tag and no attribute value, the entities of `src/entities.json` (HTML 4.01 and `&apos;`) and numeric ones decoded, a line end at each block boundary, no content of `script` or `style`.
- `electron.json` — what the minimum Electron of ZotLit (`obsidian.minElectronVersion` in `apps/obsidian/package.json`) needs on Linux and Windows. When the minimum changes, run `node scripts/electron-facts.ts --version <version> --work <empty folder> --out electron.json` and review the diff.

## Version

Show each change of the tokens or the record rules in a smoke string of `fixtures/smoke.json`: `scripts/index-version.test.ts` then tells what to do with `VERSION` and its pin. An index stores the version it was built with, and another version rebuilds it.

## Build

This pipeline also builds the ZotLit Native Addon of `packages/native`: its two macOS files are binaries of the Tokenizer Build.

Linux needs `libgcc_s.so.1` for `_Unwind_Resume` of the prebuilt `alloc`; Electron needs it too.

A build of one commit gives the same bytes each time on one runner image. Another machine's SDK and C compiler can give other bytes: CI gives the bytes that ship.
