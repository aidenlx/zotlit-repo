# @zotlit/page-store

A SQLite VFS for the SQLite Engine that keeps each database file as rows of zstd-compressed chunks in a row store. ZotLit Cloud runs it in a Durable Object. No plugin bundle imports it.

## Where a change goes

- `src/row-store.ts`: the port `RowStore`, and `stopOnFailedWrite`. `src/memory-row-store.ts` is the store for tests, and `src/durable-object.ts` the store over `ctx.storage.sql`.
- `src/page-store.ts`: `openPageStore` and the VFS methods.
- `src/stored-file.ts`: one database file, its changed pages and its spill.
- `src/journal-file.ts`: the rollback journal and the statement journal.
- `src/chunk-store.ts`: the codec, the cache, the staged segments, the write of a commit, and the moves after it.
- `src/held-row-store.ts`: a row store that holds commits in memory up to a limit.

Before you change a commit, a journal or a spill, or how a host opens the store, read [README.md](README.md): it tells when SQLite commits, and what the limits do not bound.

## Rules

- Each write runs in a transaction of the row store, and no read, decode or encode runs inside one. In a Durable Object, a write outside a transaction holds the output gate to the end of the turn, and the gate resets the object after 30 s.
- A write or a commit that fails changes nothing that a later read gets.
- A caller ends the engine or the process on a failed write or commit (the Replica calls `ctx.abort()`). Else SQLite keeps the changed pages, and the next write stores them.
- Open one connection that writes at a time to each database file: the VFS takes no file lock. A connection with `readOnly` reads the last commit, also while the other one has an open transaction. Close it before the next commit, or it can mix the pages of two commits, with no error.
- Give no database a name that ends in `-journal`, `-wal`, `-shm` or `-spill`: SQLite and the page store derive these names. With a stored file `<file>-wal`, each commit to `<file>` is lost with no error.
- Do not use `attach` to write two files: a commit on both is two transactions, and SQLite can answer OK when the second one failed.
- Give the tables of the Durable Object store no index beside the primary key: each index entry is one more billed row.
