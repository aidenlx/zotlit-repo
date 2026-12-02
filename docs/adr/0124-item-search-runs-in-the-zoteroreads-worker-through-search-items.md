# Item search runs in the ZoteroReads worker through `SearchItems`

Item search behind the Citation Suggester, the quick switcher, and every Item picker runs in the ZoteroReads Web Worker behind one operation, `SearchItems`, backed by the SQLite full-text index and Search Tokenizer of [ADR 0122](0122-item-search-has-one-engine-a-sqlite-full-text-index-with-the-search-tokenizer.md).

The renderer sends the local IDs of the Libraries in Library Scope, the query, and a limit, and receives the shown part of each `Item` with title highlight ranges in rank order. No score crosses the wire, and `IndexItems` and `IndexSignature` stay out of the ZoteroReads contract. The worker owns the search lifecycle, index identity, and hydration against the same read copy so results always describe one state.

## Decision

- **One hydrated operation.** `SearchItems` takes canonical `libraryIDs`, `query`, and `limit` (and, for an empty query, the cited Indexed Keys and request Uses), and returns the shown part of each `Item` with UTF-16 title highlight ranges. The renderer reads the full `Item` once, at the pick. A bare Zotero key is library-local, so an exact key search returns matches across the requested libraries and falls through to text search when none matches.
- **Worker-side lifecycle and stale-while-revalidate.** The index lives in SQLite ([ADR 0122](0122-item-search-has-one-engine-a-sqlite-full-text-index-with-the-search-tokenizer.md)), and the requested libraries filter each query instead of naming an index. For the Zotero database file, a `changed` event follows the index from a change mark (the per-Library `clientVersion` counters where the database has them, otherwise `clientDateModified`) and a fingerprint of Item IDs weighted by parent Item ID for child activity. A small change is written before the search answers; a larger one is written by one background fiber for each read copy, and a newer read copy interrupts it. Searches answer from the held index while it updates, yielding with `Effect.yieldNow` between batches so concurrent reads interleave. While a build runs, `SearchItems` fails with `SearchIndexBuilding` and the renderer answers empty.
- **Cancellation is a fiber interrupt.** Each search surface (a picker, the Citation Suggester) runs its searches in one `FiberHandle`; a new keystroke interrupts the previous search in the worker while leaving an active rebuild running for the next caller.
- **Thin renderer facade.** `ItemLookup.search(query, { limit })` resolves Library Scope to canonical IDs, attaches Library labels from the requested scope (so a Library rename needs no rebuild), prewarms on ready and scope change, and returns empty while the database is unavailable.
- **Empty query and tie-breaking.** An empty query puts cited Indexed Keys first, then sorts by Last Activity (with request Use in epoch milliseconds only able to raise activity) and Indexed Key. Scored ties break by modification time, Zotero key, and requested library order.

## Considered Options

- **Worker-side MiniSearch index with the `jieba-wasm` Chinese Segmenter**: we ran MiniSearch inside the worker with a `jieba-wasm` Managed Binary in the Resource Pack (and `Intl.Segmenter` fallback), and dropped it in [ADR 0122](0122-item-search-has-one-engine-a-sqlite-full-text-index-with-the-search-tokenizer.md) because one SQLite FTS5 index with the Search Tokenizer handles every library source and CJK segmentation without maintaining a second in-memory index or `jieba-wasm` realm state.
- **Renderer-side index streaming `IndexItems` slices**: kept index heap (~100 MB at 100,000 items), build CPU, and worst-case queries on the main thread, causing GC pauses during large operations. Dropped in favor of worker ownership.
- **Borrowing `cm-chs-patch`'s `cut` function**: a third-party runtime function cannot cross into a worker and should not govern search quality.
- **Lean hits with renderer-side hydration**: adds a second round trip per keystroke with no caller that wants unhydrated hits.
- **Explicit index handles (`OpenIndex`, `Search`, `Reindex`)**: adds four operations when all pickers share one facade.
- **Timer-based yields (`setTimeout(0)`) between slices**: nested-timer clamping added 38–40 % build time compared to `Effect.yieldNow`.

## Consequences

- Index heap and worst-case search work stay off the renderer thread (on 10,000 synthetic items, renderer heap stays within +0.3–0.5 MB after GC and max frame gap stays at 18 ms with zero long tasks).
- Where the database has no `clientVersion` columns, the change mark falls back to second-precision `clientDateModified` and scans the boundary second again, accepting the rare missed change around a refresh or a `skipAll` Zotero write.
- Index responsiveness proofs live in [citation-index.e2e.ts](../../packages/e2e/src/citation-index.e2e.ts) and [e2e-run-note-helpers.ts](../../packages/e2e/src/e2e-run-note-helpers.ts).
