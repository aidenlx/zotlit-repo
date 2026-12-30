# Search text

A researcher who types `cafe`, `muller`, `lodz` or `strasse` finds café, Müller, Łódź and Straße in each search field and filter of ZotLit, as in Zotero and in Obsidian. One fold does it: the rule of Zotero's `normalizeForSearch` (NFKD, no marks U+0300 to U+036F, lower case, the letters of `packages/search-tokenizer/src/letters.json`, NFC). ZotLit adds one rule that Zotero does not have: the Chinese characters of one group of `packages/search-tokenizer/src/chinese-variants.json` are the same character, so `数据` finds 數據 and `臺灣` finds 台湾.

| The text is compared in                                       | Use                                                                                                                                                                    |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SQL: the full-text index, a citation key                      | the Search Tokenizer and `zot_fold`                                                                                                                                    |
| TypeScript: Zotero data, or a list with no Obsidian suggester | `searchFold` of `@zotlit/shared/search-fold` on the text and on the query; `searchRanges` for a highlight, because a fold changes the length (ß, œ, ², a decomposed é) |
| An Obsidian suggester or modal                                | `prepareSimpleSearch` or `prepareFuzzySearch` of `obsidian`, with no lower case before it                                                                              |
| A Filter Expression that ZotLit writes                        | `icontains`, which folds both sides: `title.icontains("Müller")`; `fold()` on both sides for another comparison: `citationKey.fold() == "Müller2020".fold()`           |
| SQL: the text of a note                                       | `zot_note_text(note)`, the text of the note's HTML, which the index and the marks of the note read, so a range is an offset in that text                               |
| The text of a link into a PDF, with the text of its page      | `matchKey` and `foldVariants` of `@zotlit/shared/text-norm`. They keep each mark, sign and voicing, because `ガラス` is not `カラス` and `−10` is not `10`             |
| The find bar of the PDF reader                                | `foldChinese` of `@zotlit/shared/text-norm`, as `foldText` of `PDFFindController`. The options of the find bar are for the marks and the letter case                   |

## Typographic marks

A PDF or a web page writes quotes and dashes that a researcher does not type. The fold gives each the mark of the keyboard, so `don't` finds don’t and `self-report` finds self–report.

| Marks                                                                 | Fold to | In the full-text index                                                                                 |
| --------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------ |
| ’ ‘ ‛ ‚ ′ ` ʼ, and ＇, which NFKD makes '                             | `'`     | joins two letter runs: `dont` finds don’t                                                              |
| “ ” „ ‟, and ＂, which NFKD makes "                                   | `"`     | a gap between two words                                                                                |
| ‐ ‒ – — ― − ⁃ ⸺ ⸻ ־, and ‑ ﹘ ﹣ － ⁻ ₋, which NFKD makes one of them | `-`     | joins two letter runs: `selfreport` finds self–report. Digits do not join, so COVID–19 stays two words |
| the soft hyphen U+00AD                                                | nothing | joins two letter runs: `international` finds a word that a soft hyphen splits                          |

NFKD makes ″ two primes, so it folds to `''`, and ´ a space and a combining mark, so it folds to a space. The guillemets « » ‹ › keep their form: each is a quotation mark of its own, and as a ' it would join two words.

## Chinese variants

`generate:chinese-variants` of `@zotlit/search-tokenizer` makes the table from OpenCC. It joins the Simplified, Traditional, Taiwan and Hong Kong forms of a character. The table reads characters, not words, so one form can have two words of the other script: 头髮 and 发現 share 发, and `后` finds both 後 and 后. A search of two characters or more seldom meets this. Japanese kanji that are in a group fold too, so `机` finds 機. A kanji that no group has, such as 気, 込 or 峠, and kana and Korean keep their form.

The first character of a group can be a rare form (里 folds to 哩). Compare the folded text, and never show it.

## Enforcement

| Rule                                                                                                                                                  | What enforces it                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A search in TypeScript compares folded text, not lower-cased text                                                                                     | the lint `zotlit-search/no-lowercase-match`                                                                                                                                                                                                        |
| The tokenizer and `searchFold` fold the same letters                                                                                                  | one table, `packages/search-tokenizer/src/letters.json`, which `build.rs` and `searchFold` read                                                                                                                                                    |
| The tokenizer and `searchFold` fold the same Chinese variants                                                                                         | one table, `packages/search-tokenizer/src/chinese-variants.json`, which `build.rs` and `@zotlit/shared/text-norm` read; `search-tokenizer.test.ts` of `@zotlit/zotero-reads` compares `zot_fold` with `searchFold` on each letter, mark and number |
| The tokenizer and the TypeScript code agree on the characters that are a token each                                                                   | one table, `packages/search-tokenizer/src/unspaced.json`, which `build.rs` and `@zotlit/shared/text-norm` read; the ICU test in `src/lib.rs`, and `search-tokenizer.test.ts` of `@zotlit/zotero-reads`                                             |
| A key of the letter table is a character that NFKD and lower case keep, or the fold never reads it                                                    | `build.rs` refuses another key                                                                                                                                                                                                                     |
| A SQL candidate plan of a filter keeps each row that the filter finds: `icontains` has no text sweep, because SQL LIKE ignores only ASCII letter case | the parity suite of `@zotlit/item-query` (`title.icontains("eclair")` finds Éclair) and `text-sweep.test.ts`                                                                                                                                       |
| A design of a behaviour that Zotero or Obsidian has too reads it in `refs/` first and says what each does and where ZotLit differs                    | review                                                                                                                                                                                                                                             |
