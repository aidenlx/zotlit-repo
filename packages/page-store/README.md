# How the page store works

## When SQLite commits

The commit point is the end of the rollback journal: a truncate to 0 bytes, a write of 28 zero bytes at offset 0, or a delete. SQLite does this at the end of each write transaction, a commit or a rollback, and at no other point of an open one (`pager_end_transaction` and `zeroJournalHdr` in `src/pager.c`). [Pull request 1219](https://github.com/aidenlx/zotlit-repo/pull/1219) has a probe of each VFS call.

- With `journal_mode = memory` or `off`, the page store sees no journal, and the commit point is `SQLITE_FCNTL_COMMIT_PHASETWO`. A commit that fails there drops the changes, but SQLite keeps the changed pages.
- A commit that fails at the end of the journal fails that end: the journal stays whole, and SQLite rolls back from it.
- After the end of the journal, SQLite can make the file smaller. That write is not part of the commit, so its failure gives no error.
- A write that gives a page the bytes of the last commit, as a rollback does, removes the change of that page. So a rollback writes no chunk for it.

No database can go into WAL. `xWrite` refuses a write of 2 to byte 18 or 19 of page 1, so `journal_mode = wal` answers `SQLITE_IOERR_WRITE`.

## Spill and staged segments

A transaction whose changed pages pass `spillBytes` writes its oldest ones as staged segments: rows of `page_store_staged`, each up to 256 KiB. A commit whose encoded chunks pass `commitBytes` stages them the same way first.

- No read of a chunk sees a segment. The end of the transaction writes the changed chunks and deletes the segments of the file and its journals in one transaction, so a stop before it keeps the last commit.
- `openPageStore` deletes the segments that a stopped transaction left.
- Each segment gets a number that no other segment had, so a cached slot of a dropped segment is never read again.
- A journal record whose page equals the last commit keeps only its page number and checksum. The other bytes of a journal go to the stored file `<journal>-spill`, which never commits, and count in the limit.

**Cost in billed rows:** one for each changed chunk, and one when the file size changes. A spilled transaction adds one row to write and one to delete for each segment, and one read for each spilled page that SQLite reads again. `src/workerd.test.ts` counts the rows of a build with no spill in Miniflare, as Cloudflare bills them.

## A wiped file

A delete of a row leaves its bytes in the free pages of the object, and a Durable Object refuses `pragma secure_delete`, `pragma auto_vacuum` and `vacuum`. So `durableObjectRowStore` takes a `wipedFile`. That file and its journals have two tables of their own, `page_store_wiped_chunks` and `page_store_wiped_staged`, and each delete there first writes zeros over the bytes. The free pages stay in the object, with zeros, and `databaseSize` does not count them.

The zeros reach every byte because SQLite writes these rows in place and never moves them:

- **An update to a value of the same length writes over the old one** (`btreeOverwriteCell` in `src/btree.c`). So each chunk has a slot of one fixed length, with the length of its data in the first 4 bytes. A slot that a smaller file no longer uses stays, with zeros.
- **A new row at the end of the table moves no other row** (`balance_quick`). So the slots are made in the order of their index.
- **The first split of a table does move rows**, and leaves a copy in its first page. So four rows of zeros, with IDs below 0, make that split before a chunk comes.

`apps/cloud-replica/src/pdf-texts.test.ts` looks for the bytes in the file of the object after a purge. It fails when the first or the third rule is broken. `src/wiped-file.test.ts` writes the last chunk first, and fails when the second is broken.

**Cost:** each write of a chunk is one more billed row for a new slot, and a delete writes all bytes of the file. Delete the end of a large file in steps, with a wait for the confirm after each one.

## Memory

The host sets `cacheBytes`, `spillBytes` and `commitBytes` as shares of its budget (the Replica: `apps/cloud-replica/src/limits.ts`). During a commit, the memory is `spillBytes`, the journal records, one segment and `commitBytes`. `takeCounters().heldPeakBytes` gives the peak of the changed pages and the memory files. The held store holds at most two times its limit and one chunk.

`spillBytes` bounds the changed pages and the journals in the journal modes delete, truncate and persist. It does not bound:

- **Temporary files:** a temporary table, a sort, and the copy that `VACUUM` makes. The Replica runs no `VACUUM`.
- **Journals that SQLite keeps in its own memory**, with `temp_store = memory` or `journal_mode = memory`. In the second case the changes of a rolled-back transaction also stay until the next commit. The Replica sets `temp_store = file` and `journal_mode = truncate`.
- **A statement journal while two stored files have an open write transaction:** the page store cannot tell which file it belongs to. The Replica writes to its file of PDF texts only while no sync of the library runs.
- **The map of staged chunks:** about 116 B of heap for each chunk of the file, 2.8 MiB for a copy of 100,000 items.
- **The record index of the journals:** up to 39 B of heap for each page of the file, 3.6 MB for a copy of 100,000 items.
