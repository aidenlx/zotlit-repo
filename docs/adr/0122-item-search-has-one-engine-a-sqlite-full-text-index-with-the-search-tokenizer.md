# Item search has one engine: a SQLite full-text index with the Search Tokenizer on every host

Item search had two engines, an in-memory MiniSearch index with the Chinese Segmenter and the full-text index of the online library, and they ranked results differently. The ZoteroReads worker now answers `SearchItems` from a SQLite full-text index for every library source, and the Search Tokenizer splits the words for indexing and for queries, so each host and each source gives the same results, Chinese, Japanese and Korean text included. One index on disk is built once, kept current from the change feed and ready at the next start, where the MiniSearch index lived in worker memory, was built again at each start and needed a 4 MB segmenter in the pack.

## Consequences

- Search needs the Resource Pack on every source: on desktop the tokenizer is a SQLite extension of the pack, and on Mobile it is part of the SQLite Engine of the pack.
- A change of the tokenizer version builds the index again on the first start after the update.
- A search outside the index, in TypeScript, folds with `searchFold` of `@zotlit/shared/search-fold`, the fold of the tokenizer: both read the letter table `packages/search-tokenizer/src/letters.json`. [Search text](../../policies/search-text.md) says which function each place uses.
