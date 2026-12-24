# @zotlit/db

## Clients

`ZoteroDatabase` (`src/client/database.ts`) names no driver, so the engine runs on any synchronous SQLite driver.

## Queries

SQL with a fixed text is in the `sql/` folder beside its module, and the module imports the `.sql` file. Read the [query policy](policies/query-authoring.md) before you write a statement.

## Enforced rules

| Rule                                                                                                                | Enforced by                                                   |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| One statement reads a list of ids or keys                                                                           | `zotlit-db/keyed-reads` in `src/queries` and `src/item-query` |
| A `.sql` statement reads all of a table that grows with the library only with a `-- @scan` reason                   | `pnpm lint:files` on the module that imports it               |
| A statement fits each layout, its named types fit the columns, and each header line is one that the mapper can read | `pnpm lint:files` on the module that imports it               |
| A module imports each `.sql` file                                                                                   | `pnpm lint:unused`                                            |
| An export has a reader in product code; a test is no reader                                                         | `pnpm lint:unused`                                            |

## Item fields

Use `FIELD_ALIASES` from `@zotlit/zotero-types` for type-specific → base-field resolution.

## Date and language parsing

`item.date` and `item.language` are raw strings — the query layer does not parse them. Consumers call `parseItemDate` at the use site.

## Template data (`zt` variables)

The contract extractor (`scripts/generate-contract.ts`) reads the types with the TypeScript 7.1 API from `tsrs/sync`.

## Item Query readers

Test readers on the scenario database (`@zotlit/db-testing/scenario`, opened with `connectClient` from `src/desktop/node-client.ts`); `seedBulkLibrary` adds a Library of any size for a test that needs several pages.

A Zotero database has no `sqlite_stat1`, so SQLite starts a join at `items.libraryID = ?` and reads every `items` row of the Library. In each statement, write the Library term as `+i.libraryID`, and read the whole Library in windows of Item IDs, as `readTagValues` does.

Resolve the Target Libraries from `readLibraries` (`src/item-query/libraries.ts`).

## Layout of a copy

A reader that selects a column some copies lack asks `layout.has(table, column)`, and the column goes in `OPTIONAL_LAYOUT_COLUMNS` (`src/item-query/layout.test.ts`). A copy keeps its first layout for the life of its client: a test that changes the layout of a copy reads it again through a new client.

## Web Library Replica

- The mapping follows the Zotero client at commit 213b0d7d7 (AGPL-3.0): the field, creator, tag, note, attachment and annotation rules of `Zotero.Item.prototype.fromJSON` and the item save, and `_updateGlobalSchema` for the vocabulary IDs. Change a rule together with its source there.
- The replica is deliberately more tolerant than the client's strict sync (`fromJSON(..., { strict: true })`): where the client's save throws and the object waits in its sync queue, the replica stores what a reader can use and logs or reports the rest, and skips an item of an unknown item type, annotation type or link mode as a `ReplicaProblem`.
- Local numeric IDs differ between any two Zotero databases; the parity tests compare by key.

## Search indexes

- Each word index (`itemIndex`, `unitIndex`, `pageIndex`) has an ends table (`itemEnds`, `unitEnds`, `pageEnds`). Write and remove rows through `insertTexts` and `deleteTexts` (`src/search/text-index.ts`): they write both tables, so the two have the same row IDs while only builds with ends tables write the store. An earlier build writes the word index only, and `hasShapeOf` does not see that the rows differ. An ends table gives row IDs only: a phrase, a column filter or a position needs the word index.

## Item Index

- A caller gives the index connection: the Item Index tables are in its main schema, and the unqualified Zotero table names resolve to the library source (the same file for the Web Library Replica, the read clone attached as `zotero` for the Zotero File Source). The Search Tokenizer is loaded on it (`zot_name`, `zot_year`, `zot_fold`). The caller opens one transaction for each call and lets a throw leave the transaction callback, so that the transaction rolls back and the items stay in the queue.
- A build of the local index writes every record first, then creates one key index in each step (`createMissingKeyIndex`), because an insert into a present index rewrites pages all over it. `followLocalSearchIndex` goes on with the missing indexes after a stop.
- The Web Library Replica writer (`src/replica/writer.ts`, `src/replica/close.ts`) writes the same records and key rows as `src/search/records.ts`, from the Web API data, so a change to the record rules changes both. `replica-search-rows.test.ts` of `@zotlit/zotero-reads` compares the two.
- The replica stamp holds no index version and no tokenizer version. When `itemIndexMeta` of a replica names another version, or the Item Index has other table statements (such as no ends table), the open writes nothing to the Item Index (`replicaItemIndexBuild`, `src/search/replica-index.ts`) and marks a unit index of another version, of another tokenizer version or with other table statements as old in one row (`markStaleUnitIndex`), so a unit search says Building until the build. Bounded steps make new Item Index tables in the same file (`startReplicaItemIndexStep`: the ends table, each key index, then the texts, then the tables of the queue), queue its items (`queueReplicaSearchRange`) and write their records (`writePendingItemRecords`). A drop of a whole old index at the open stopped the SQLite Engine on OPFS of a Pixel 7a for 160 ms at 100,000 items, so each step drops one part. These steps write no unit: the replica writer keeps a current unit index current, and the unit build makes a unit index that differs in one of these three again.
