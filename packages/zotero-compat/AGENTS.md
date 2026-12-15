# @zotlit/zotero-compat

The functions that reproduce a value that the Zotero client computes from a record, and the client data that they read. The importer of the Web Library Replica (`@zotlit/db/replica`, `src/replica/{normalize,writer}.ts`) calls them and keeps the SQL. This package is the one place to compare ZotLit with the Zotero client: its tests are the compatibility record.

- The reference is zotero/zotero at commit 213b0d7d7 (AGPL-3.0; `NOTICE` names each derived file). Its `chrome/content/zotero/xpcom/utilities` is the submodule zotero/utilities at commit 4051881d5.

## Interface

Each function takes the value of one field of a Web API record and the context that the client reads from its environment as explicit arguments: the time zone, the current year, the client language. It gives the value that the client stores. `undefined` or `null` means that the client stores no value; the importer chooses what to do then (log, leave out, or use the time of the apply).

`src/provenance.ts` holds the provenance of each function export: the client function that it reproduces, its places in zotero/zotero at the reference commit, the Zotero tests that its cases come from, and its local test. The type of the record and `scripts/provenance.test.ts` refuse an export without a row. The other cases of each test file are hand-derived from the client source; each test name says which client behaviour it holds. Keep each expected value unless the client changes.

- The client trims and normalises (NFC) a field value, a creator's first, last and single name, a tag name, a collection name and the annotation author name, text, comment, colour, page label and sort index. It does not normalise the note HTML (`cleanNoteText` trims it and removes control characters), the annotation position, the relation URIs or the attachment file name, path and content type.
- `noteToTitle` reads the note in linear time with no recursion and no dependency.

## Known differences from the client

`src/known-differences.ts` holds each accepted difference with its reason. The second half of the record is the list of tolerant cases in the database guide (`packages/db/AGENTS.md`, Web Library Replica): values that the client refuses and the replica stores, such as an annotation colour or sort index that the client rejects (`xpcom/data/item.js:4535`). They are importer policy, and `packages/db/src/replica/writer.test.ts` holds each one.

The replica has other differences that no function of this package computes (local numeric IDs, columns of local history); the database guide (`packages/db/AGENTS.md`) holds them with the parity tests.

## The search fold

`searchFold` of `@zotlit/shared/search-fold` is the fold of the Search Tokenizer, which each search of ZotLit uses. `src/search-fold.test.ts` runs `normalizeForSearch` of the client (`zotero-client/normalize-for-search.js`, an extract of `chrome/content/zotero/xpcom/utilities_internal.js` that `vendor-upstream.ts` writes) on each code point and holds each difference in `DIFFERENCES`, with its reason. When an update changes the function, that test fails: change `searchFold` and the Search Tokenizer together (a new tokenizer `VERSION` rebuilds each index), or add a row with the maintainer's acceptance.

## Third-party dependencies

| Package    | Reason                                                                             | Size in the Worker bundle                                                                                                         |
| ---------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `arkregex` | typed capture groups of the date and ISBN patterns, through `@zotlit/config/regex` | under 100 B minified; the Worker bundle already held it through `@zotlit/zotero-types` and `@zotlit/db`, so this package adds 0 B |

## Update to a new Zotero version

Run `pnpm --filter @zotlit/zotero-compat update-client <ref>`. It vendors the client files at the new commit, regenerates the tables, lists each port whose client places or Zotero tests changed, and runs the tests of this package and of `@zotlit/db`, which hold the replica against the desktop database. Then:

1. Compare each listed port with its client function. Change a port together with its source, and update its row in `src/provenance.ts` and the commits in this guide.
2. A case that now fails is a change of the client: change the port and keep the case, or add a row to `src/known-differences.ts`, with the maintainer's acceptance. Remove a row that the client no longer differs from.
