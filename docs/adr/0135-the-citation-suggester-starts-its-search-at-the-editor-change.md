# The Citation Suggester starts its search at the editor change

Decided in issue #804, after the measurements of issue #759.

## Context

A phone CPU runs 4 to 6 times slower for the first tens of milliseconds after an idle time. The statements of one key take 8 ms (Pixel 7a) and 5 ms (iPhone SE) when keys follow each other at once, and 35 ms and 29 ms after 300 ms of idle. Obsidian calls `getSuggestions` from a 50 ms timer after the editor change, so a search that starts there finds an idle Worker and runs at the low speed. The engine, the file system and the tokenizer are not where the time goes.

## Decision

- **Early start.** While the suggestions are open, the Citation Suggester starts the search of a key at the `editor-change` event, through the `onEditorChange` callback hook of the `Workspace` tag. `getSuggestions` takes that one pending answer when its query, editor and note are equal, and searches as before in each other case. The search runs in the same session ([ADR 0124](0124-item-search-runs-in-the-zoteroreads-worker-through-search-items.md)), so a newer key interrupts the older search, and the rows, their order and their highlights are those of a search from `getSuggestions`.
- **One pending answer, no cache.** The Suggester holds the answer of the newest key only until `getSuggestions` takes it. A change of the search state, the arrival of the cited Items, a text that leaves the trigger and the close of the suggestions drop it ([ADR 0134](0134-the-zotero-database-path-meets-phone-budgets-and-keeps-no-cache-of-library-data.md)).
- **IME composition.** A change with marked text starts no early search; `getSuggestions` searches the marked text as before, so pinyin letters still find a romanized author. The text that the composition commits starts one early search, at the editor change or at `compositionend`, whichever comes last. A keyboard that holds the composition itself (Gboard pinyin) sends only the committed text, which is one editor change and one early search.
- **Listeners live with the suggestions.** The editor-change handler and the `compositionend` listener are registered when the search session opens and removed at the close.

## Considered Options

Each is measured in the investigation of #759 (2026-12-02).

- **Less work for each key in the index** (a compact row for the shown part of each Item, the newest 50 Item IDs for each 1-2 letter prefix, a ranked window of 100). It cuts the answer by 6 to 12 ms, which the user does not see once the answer is ready before Obsidian asks. It adds 4.6 to 10.9 MB to the replica and rows that must follow each sync. Held until early searches go unused.
- **FTS5 `optimize` after the bulk build.** 2 % on a Mac, 3 to 4 MB of free pages.
- **An engine build with -O2, -O3 or SIMD.** No gain on the phones, and 260 to 290 kB more in the Resource Pack.
- **A larger page cache, another page size, memory journals or a memory file system.** Within 1.5 ms of the present values, and the Worker memory rises above its 8 MiB floor.
- **Contentless FTS, one JSON row for each result set, one joined statement.** Within 2 % on a Mac.
- **A Worker that stays busy between keys.** It removes the idle penalty and uses one core without stop. A control only.
- **No search of the marked text during a composition.** Rejected by the maintainer: the list during a composition stays as it was.

## Consequences

- The part of each key that ZotLit owns (call of `getSuggestions` to shown, release builds, p50/p95 ms, 3 passes of 49 keys, 2026-12-03):

  | Items   | Pixel 7a before | Pixel 7a after | iPhone SE before | iPhone SE after |
  | ------- | --------------- | -------------- | ---------------- | --------------- |
  | 10,609  | 63/112          | 14/31          | 40/60            | 9/21            |
  | 25,750  | 70/124          | 12/28          | 46/74            | 9/20            |
  | 106,090 | 101/158         | 30/69          | 65/119           | 14/68           |

  Key to shown at 10,609 Items: Pixel 129/178 to 78/94, iPhone 97/117 to 66/79. The longest Worker stop on the Pixel is 56, 56 and 116 ms before and 44, 59 and 68 ms after.

- A key that a faster key replaces costs one search that the Worker interrupts. With real keys at 30 to 55 ms on the Pixel, each key started one search and the shown list was that of the last key.
- A marked text that finds no Item closes the suggestions, and with them the listeners. The committed text then opens them through `getSuggestions`, at the speed before this decision.
- The test "starts the search at the editor change, before Obsidian's 50 ms wait ends" in [editor-suggest.test.ts](../../packages/citations/src/obsidian/citation-suggest/editor-suggest.test.ts) holds the rule, and the citation journey of [walkthrough.e2e.ts](../../packages/e2e/src/walkthrough.e2e.ts) holds the order of search and question for fast keys and a composition.
