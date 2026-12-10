# @zotlit/db

## Clients

The Node client reads each integer of a query with a mapper as a `bigint`, so an integer `sql` field takes a number mapper (`.mapWith(Number)`, or `epochMilliseconds` from `src/item-query/scan-page.ts`), and `src/desktop/number-fields.test.ts` fails on a field without one.

## Item fields

Field naming follows type-specific names — `BookSectionFields.bookTitle`, not `publicationTitle`. Use `FIELD_ALIASES` from `@zotlit/zotero-types` for type-specific → base-field resolution.

## Item Query readers

Define each statement with `defineStatement` in `src/item-query/database.ts` and name its reader: it is the one place where a driver call becomes an Effect, a thrown value becomes `ItemQueryDatabaseError`, and `ItemQueryStatementObserver` (a reference with a no-op default) gets the reader, the parameters, and the rows of each statement.

A Zotero database has no `sqlite_stat1`, so SQLite starts a join at `items.libraryID = ?` and reads every `items` row of the Library. In a statement that starts at a leaf, an ID list, or an Item ID scan cursor, write the Library term with `unindexed` (`src/item-query/database.ts`), and check the plan with `EXPLAIN QUERY PLAN` on a Stress Build (`pnpm fixture stress --library-items 100000`).

## Web Library Replica

- The mapping follows the Zotero client at commit 213b0d7d7 (AGPL-3.0): the field, creator, tag, note, attachment and annotation rules of `Zotero.Item.prototype.fromJSON` and the item save, and `_updateGlobalSchema` for the vocabulary IDs. Change a rule together with its source there.
- The replica is deliberately more tolerant than the client's strict sync (`fromJSON(..., { strict: true })`): where the client's save throws and the object waits in its sync queue, the replica stores what a reader can use and logs or reports the rest, and skips an item of an unknown item type, annotation type or link mode as a `ReplicaProblem`. `src/replica/writer.test.ts` states each case.
- `src/replica/parity.test.ts` holds the readers equal on the scenario database and on a replica built from its Web API records (`@zotlit/db-testing/web-api`). `@zotlit/db/replica/parity-pair` gives the pair to the parity tests of Item Query and item lookup; it names each change it makes to the scenario database and each column parity leaves out (`PARITY_LEAVES_OUT`). Each entry of that list is in one of two states: the reader layout lacks it, and for a column `parity.test.ts` writes another value into the replica and holds every reader result unchanged. Local numeric IDs differ between any two Zotero databases; the parity tests compare by key.

## Item Index

- A caller gives the index connection: the Item Index tables are in its main schema, and the unqualified Zotero table names resolve to the library source (the same file for the Web Library Replica, the read clone attached as `zotero` for the Zotero File Source). The Search Tokenizer is loaded on it (`zot_name`, `zot_year`, `zot_fold`). The caller holds one transaction for each call and rolls it back when the call throws; the items then stay in the queue.
- `src/search/records.ts` is the one writer of a record, a key row or a queue removal: `writeSearchRecords` for named items and `writePendingSearchRecords` for one step of `itemIndexPending`.
