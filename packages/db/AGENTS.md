# @zotlit/db

## Clients

Every query, reader and context takes a `ZoteroDatabase` (`src/client/database.ts`, exported from `@zotlit/db`): the Drizzle SQLite database in the synchronous result mode over the Zotero relations. It names no driver, so the engine runs on any synchronous SQLite driver. An adapter makes the client: `@zotlit/db/client/node` over `node:sqlite`, which only a desktop host and Node tests import, and `@zotlit/db/client/wasm` (`src/client/wasm.ts`), which opens a file of a loaded `@zotlit/drizzle-sqlite-wasm` module with the Zotero relations and runs in the Worker zone. The Node client reads each integer of a query with a mapper as a `bigint`, so an integer `sql` field takes a number mapper (`.mapWith(Number)`, or `epochMilliseconds` from `src/item-query/scan-page.ts`), and `src/desktop/number-fields.test.ts` fails on a field without one. The adapter is in `src/desktop/node-client.ts`, because it needs Node; the `./path` export (`src/lib/zt-path.ts`) joins and normalises paths in pure code with `/` separators.

## Item fields

Field naming follows type-specific names — `BookSectionFields.bookTitle`, not `publicationTitle`. Use `FIELD_ALIASES` from `@zotlit/zotero-types` for type-specific → base-field resolution.

## Date and language parsing

`item.date` and `item.language` are raw strings — the query layer does not parse them. Consumers call `parseItemDate` at the use site.

## Template data (`zt` variables)

### Generated contract artifacts

The `zt` types plus their doc comments are the single source of truth for the template contract. `scripts/generate-contract.ts` extracts them into a contract IR and emits one JSON Schema per data root, both committed under `src/contract/generated/`.

- The extractor parses with ts-morph's vendored frozen TypeScript 6, not the repo's TypeScript 7. See [ADR 0015](../../docs/adr/0015-template-contract-artifacts-generate-from-ts-types.md).

## Item Query readers

Define each statement with `defineStatement` in `src/item-query/database.ts` and name its reader: it is the one place where a driver call becomes an Effect, a thrown value becomes `ItemQueryDatabaseError`, and `ItemQueryStatementObserver` (a reference with a no-op default) gets the reader, the parameters, and the rows of each statement. Test readers on the scenario database (`@zotlit/db-testing/scenario`, opened with `connectClient` from `src/desktop/node-client.ts`); `seedBulkLibrary` adds a Library of any size for a test that needs several pages.

A Zotero database has no `sqlite_stat1`, so SQLite starts a join at `items.libraryID = ?` and reads every `items` row of the Library. In a statement that starts at a leaf, an ID list, or an Item ID scan cursor, write the Library term with `unindexed` (`src/item-query/database.ts`), and check the plan with `EXPLAIN QUERY PLAN` on a Stress Build (`pnpm fixture stress --library-items 100000`).

Every table and column a reader statement reads belongs in `ITEM_QUERY_LAYOUT` (`src/layout/index.ts`), or in `OPTIONAL_LAYOUT_COLUMNS` for a column that the reader selects only when the copy has it; add them with each new reader. `defineStatement` runs the layout check before the first statement on each copy, and `src/item-query/layout.test.ts` fails when a statement of a reader module that `src/item-query/index.ts` exports reads outside the manifest.

Resolve the Target Libraries from `readLibraries` (`src/item-query/libraries.ts`). It is the one Library reader: the statement of `getLibraries` (`selectLibraries` in `src/queries/libraries.ts`) through the reader seam, with the one `Library` row shape, so it gives the rows that ZoteroReads and Library Scope get. `getLibraryByGroupID` and `groupIDForLibrary` use the same statement; `libraryGroupID` puts the group in a reader's row. The other readers take one Library; a query of several Libraries calls them once for each.

## Layout of a copy

`src/layout/` is the Layout module. `readDatabaseLayout` reads the columns of each table and view and the `userdata` and `compatibility` stamps of a copy once for each client, logs the stamps, and gives the gaps against the manifest. A reader that selects a column some copies lack asks `layout.has(table, column)`; the stamps are for logging and `getSchemaVersions` only. A copy keeps its first layout for the life of its client: a test that changes the layout of a copy reads it again through a new client.

## Web Library Replica

- The mapping follows the Zotero client at commit 213b0d7d7 (AGPL-3.0): the field, creator, tag, note, attachment and annotation rules of `Zotero.Item.prototype.fromJSON` and the item save, and `_updateGlobalSchema` for the vocabulary IDs. Change a rule together with its source there.
- The replica is deliberately more tolerant than the client's strict sync (`fromJSON(..., { strict: true })`): where the client's save throws and the object waits in its sync queue, the replica stores what a reader can use and logs or reports the rest, and skips an item of an unknown item type, annotation type or link mode as a `ReplicaProblem`. `src/replica/writer.test.ts` states each case.
- `src/replica/parity.test.ts` holds the readers equal on the scenario database and on a replica built from its Web API records (`@zotlit/db-testing/web-api`). `@zotlit/db/replica/parity-pair` gives the pair to the parity tests of Item Query and item lookup; it names each change it makes to the scenario database and each column parity leaves out (`PARITY_LEAVES_OUT`). Each entry of that list is in one of two states: the reader layout lacks it, and for a column `parity.test.ts` writes another value into the replica and holds every reader result unchanged. Local numeric IDs differ between any two Zotero databases; the parity tests compare by key.

## Item Index

`src/search/` (export `@zotlit/db/search`) holds the Item Index: the full-text search of both library sources, in tables with the prefix `itemIndex`. It is Worker-zone code. Its statements are raw `sql`, because the FTS5 tables and the Item Index tables are outside the Drizzle schema.

- A caller gives the index connection: the Item Index tables are in its main schema, and the unqualified Zotero table names resolve to the library source (the same file for the Web Library Replica, the read clone attached as `zotero` for the Zotero File Source). The Search Tokenizer is loaded on it (`zot_name`, `zot_year`, `zot_fold`). The caller holds one transaction for each call and rolls it back when the call throws; the items then stay in the queue.
- `src/search/records.ts` is the one writer of a record, a key row or a queue removal: `writeSearchRecords` for named items and `writePendingSearchRecords` for one step of `itemIndexPending`.
