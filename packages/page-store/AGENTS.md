# @zotlit/page-store

A SQLite VFS for the SQLite Engine that keeps each database file as rows of zstd-compressed chunks in a row store. ZotLit Cloud runs it in a Durable Object. No plugin bundle imports it.

## Where a change goes

- `src/row-store.ts`: the port, `RowStore`. `src/memory-row-store.ts` is the store for tests; `src/durable-object.ts` (export `./durable-object`) is the store over `ctx.storage.sql`.
- `src/stored-file.ts`: one database file. Written pages stay in memory up to the spill limit (`spillBytes`); above it, the file writes its oldest changed pages to the row store in staged segments and reads them from there until the commit.
- `src/chunk-store.ts`: the codec, the cache of decoded chunks, the counters, the staged segments, and the write of one commit in one transaction of the row store.
- `src/page-store.ts`: `openPageStore` and the VFS methods. Temporary files stay in memory (`src/memory-file.ts`).
- `src/journal-file.ts`: the rollback journal and the statement journal of a stored file, in memory. A record whose page equals the page of the last commit keeps only its page number and checksum. Thus a journal keeps a few bytes for each changed page, not the page.
- `src/held-row-store.ts`: a row store over another one that holds commits in memory up to a byte limit and writes them in one transaction. A chunk that several held commits change is one row. Each commit runs in a transaction of the store below. When the chunks of one commit pass the limit, the held store writes them and the held commits in that transaction. Then the remaining writes of the commit go directly to the store below. Thus the held store holds a maximum of two times the limit and one chunk. A stop loses the held commits, never part of one. Reads see held commits before they reach the store, so a caller must end the process on a failed write (the Replica calls `ctx.abort()`): else the engine keeps the changed pages, and the next write stores them.

## Rules

- The commit point is `SQLITE_FCNTL_COMMIT_PHASETWO` on the main database file. SQLite sends it after each commit in every rollback journal mode.
- The page store holds no WAL file, so no database can go into WAL. The rules below keep WAL out for the callers of the page store. These callers are ZotLit code: they choose the file names, and no SQL text of a user gets to the engine (ZotLit Query compiles its own statements).
  - No commit can write the WAL file format into the header. `xWrite` refuses a write of 2 to byte 18 or 19 of page 1 of a stored file with `SQLITE_IOERR_WRITE`, and SQLite rolls the commit back.
  - No stored file has a name that SQLite derives. `xOpen` refuses a main database whose name ends in `-journal`, `-wal` or `-shm` with `SQLITE_CANTOPEN`. If a stored file `<file>-wal` exists, SQLite opens `<file>` in WAL with no write to the header, and each commit is lost with no error.
  - The refusal of a `journal_mode` pragma whose value SQLite reads as `wal` (each prefix of `wal`, in any case) gives the message: `SQLITE_ERROR` with a text that tells the caller what to do. It is not a safety.
- A commit on two files (`attach`) is two transactions of the row store. SQLite ignores an error of the second file after the point of no return, so that file can lack the rows of a commit that returned OK. No caller uses `attach`.
- A commit writes one row for each chunk that has a changed page, and one row for the file size when it changes. The tables of the Durable Object store have a primary key and no other index, because each index entry is one more billed row.
- A transaction whose changed pages pass `spillBytes` writes them in staged segments: rows of `page_store_staged`, each up to 256 KiB of pages, with each chunk's pages encoded on their own so that a read decodes one chunk. No read of a chunk sees a segment. The commit writes each changed chunk and deletes the segments of the file in one transaction, so a stop before it keeps the last commit; `openPageStore` deletes the segments that a stopped transaction left. A spilled transaction costs one row for each segment that it writes and deletes. It also costs one read for each spilled page that SQLite reads again. During a commit, the memory is `spillBytes`, the journal records and one segment.
- The memory of the page store is a share of the budget of the host: the caller sets `cacheBytes` and `spillBytes` (the Replica: `apps/cloud-replica/src/limits.ts`). `takeCounters().heldPeakBytes` is the peak of the changed pages and the memory files.
- `src/workerd.test.ts` runs the suite in Miniflare. Rows written there are the cursor counts that Cloudflare bills.
