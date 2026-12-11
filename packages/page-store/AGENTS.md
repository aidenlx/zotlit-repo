# @zotlit/page-store

A SQLite VFS for the SQLite Engine that keeps each database file as rows of zstd-compressed chunks in a row store. ZotLit Cloud runs it in a Durable Object. No plugin bundle imports it.

## Where a change goes

- `src/row-store.ts`: the port, `RowStore`. `src/memory-row-store.ts` is the store for tests; `src/durable-object.ts` (export `./durable-object`) is the store over `ctx.storage.sql`.
- `src/stored-file.ts`: one database file. Written pages stay in memory until its commit.
- `src/chunk-store.ts`: the codec, the cache of decoded chunks, the counters, and the write of one commit in one transaction of the row store.
- `src/page-store.ts`: `openPageStore` and the VFS methods. Journal and temporary files stay in memory.

## Rules

- The commit point is `SQLITE_FCNTL_COMMIT_PHASETWO` on the main database file. SQLite sends it after each commit in every rollback journal mode. The page store holds no WAL file, so it refuses `journal_mode = wal` with `SQLITE_ERROR`. With `locking_mode = exclusive` SQLite would accept WAL without shared memory and keep the pages in a WAL file in memory.
- A commit on two files (`attach`) is two transactions of the row store. SQLite ignores an error of the second file after the point of no return, so that file can lack the rows of a commit that returned OK. No caller uses `attach`.
- A commit writes one row for each chunk that has a changed page, and one row for the file size when it changes. The tables of the Durable Object store have a primary key and no other index, because each index entry is one more billed row.
- `src/workerd.test.ts` runs the suite in Miniflare. Rows written there are the cursor counts that Cloudflare bills.
