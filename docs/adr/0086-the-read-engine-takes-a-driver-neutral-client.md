# The read engine takes a driver-neutral SQLite client

The borrowed client of ZoteroReads ([ADR 0068](0068-the-zotero-database-runs-in-a-web-worker-behind-zoteroreads.md)) and Item Query ([ADR 0066](0066-item-query-is-a-deep-module-with-two-operations.md)) is a `ZoteroDatabase`, not the `node:sqlite` client.

`ZoteroDatabase` (`packages/db/src/client/database.ts`, exported from `@zotlit/db`) is Drizzle's `SQLiteAsyncDatabase<"sync", unknown, typeof relations>`: the SQLite database of Drizzle in the synchronous result mode, over the Zotero relations. Every query, reader, layout read and template context of `@zotlit/db`, the Item Query engine, the Template Workbench snapshot and the ZoteroReads handlers take it as a value.

- **The Drizzle type is the port.** The engine calls only Drizzle: `db.query.*` (RQB v2), `db.select`, `db.$count`, and `.prepare()` with `.all` / `.get`. It opens no transaction, registers no SQL function or collation, and reads no raw handle. So the Drizzle database type is the whole contract, and a raw-statement port would add a seam that nothing calls. The run result stays `unknown`, because each driver has its own (`StatementResultingChanges` for `node:sqlite`, `void` for sql.js) and the engine writes nothing.

## Why

A Reader plugin and a Mobile plugin need the same schema, queries and Item Query engine on SQLite-WASM in a Web Worker, where there is no Node. A prototype ran the desktop queries unchanged there through a synchronous shim. The engine was typed against the `node:sqlite` client, so each new host would have needed casts or a second copy of the types.

## Consequences

- A new host writes an adapter that returns a `ZoteroDatabase` and runs the conformance suite on it; no engine file changes.
- Code that closes a connection keeps the adapter's own type, because closing is a driver operation.
- `@zotlit/db-testing` now depends on `drizzle-orm` and `vitest`. Its lockfile entries use the same peer variants as `@zotlit/db`, so the two packages share one copy of each and the Drizzle types are compatible.
