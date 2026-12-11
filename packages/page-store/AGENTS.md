# @zotlit/page-store

A SQLite VFS for the SQLite Engine that keeps each database file as rows of zstd-compressed chunks in a row store. ZotLit Cloud runs it in a Durable Object. No plugin bundle imports it.

## Where a change goes

- `src/row-store.ts`: the port, `RowStore`. `src/memory-row-store.ts` is the store for tests; `src/durable-object.ts` (export `./durable-object`) is the store over `ctx.storage.sql`.
- `src/stored-file.ts`: one database file. Written pages stay in memory until its commit.
- `src/chunk-store.ts`: the codec, the cache of decoded chunks, the counters, and the write of one commit in one transaction of the row store.
- `src/page-store.ts`: `openPageStore` and the VFS methods. Journal and temporary files stay in memory.

## Rules

- The commit point is `SQLITE_FCNTL_COMMIT_PHASETWO` on the main database file. SQLite sends it after each commit in every rollback journal mode.
- No commit can write the WAL file format, because the page store holds no WAL file. Each way into WAL writes 2 to byte 18 or 19 of page 1. `xWrite` refuses that write to a stored file with `SQLITE_IOERR_WRITE`, and SQLite rolls the commit back. This guard is the safety. Before it, the page store refuses a `journal_mode` pragma whose value SQLite reads as `wal` (each prefix of `wal`, in any case) with `SQLITE_ERROR` and a message that tells the caller what to do.
- A commit on two files (`attach`) is two transactions of the row store. SQLite ignores an error of the second file after the point of no return, so that file can lack the rows of a commit that returned OK. No caller uses `attach`.
- A commit writes one row for each chunk that has a changed page, and one row for the file size when it changes. The tables of the Durable Object store have a primary key and no other index, because each index entry is one more billed row.
- `src/workerd.test.ts` runs the suite in Miniflare. Rows written there are the cursor counts that Cloudflare bills.
