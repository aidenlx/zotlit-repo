# Search text

A researcher who types `cafe`, `muller`, `lodz` or `strasse` finds café, Müller, Łódź and Straße in each search field and filter of ZotLit, as in Zotero and in Obsidian. One fold does it: the rule of Zotero's `normalizeForSearch` (NFKD, no marks U+0300 to U+036F, lower case, the letters of `packages/search-tokenizer/src/letters.json`, NFC).

| The text is compared in                                       | Use                                                                                                                                                                    |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SQL: the full-text index, a citation key                      | the Search Tokenizer and `zot_fold`                                                                                                                                    |
| TypeScript: Zotero data, or a list with no Obsidian suggester | `searchFold` of `@zotlit/shared/search-fold` on the text and on the query; `searchRanges` for a highlight, because a fold changes the length (ß, œ, ², a decomposed é) |
| An Obsidian suggester or modal                                | `prepareSimpleSearch` or `prepareFuzzySearch` of `obsidian`, with no lower case before it                                                                              |
| A Filter Expression that ZotLit writes                        | `icontains`, which folds both sides: `title.icontains("Müller")`; `fold()` on both sides for another comparison: `citationKey.fold() == "Müller2020".fold()`           |

## Enforcement

| Rule                                                                                                                                                  | What enforces it                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| A search in TypeScript compares folded text, not lower-cased text                                                                                     | the lint `zotlit-search/no-lowercase-match`                                                                  |
| The tokenizer and `searchFold` fold the same letters                                                                                                  | one table, `packages/search-tokenizer/src/letters.json`, which `build.rs` and `searchFold` read              |
| A SQL candidate plan of a filter keeps each row that the filter finds: `icontains` has no text sweep, because SQL LIKE ignores only ASCII letter case | the parity suite of `@zotlit/item-query` (`title.icontains("eclair")` finds Éclair) and `text-sweep.test.ts` |
| A design of a behaviour that Zotero or Obsidian has too reads it in `refs/` first and says what each does and where ZotLit differs                    | review                                                                                                       |
