# How the page store works

## When SQLite commits

The commit point is the end of the rollback journal: a truncate to 0 bytes, a write of 28 zero bytes at offset 0, or a delete. SQLite does this at the end of each write transaction, a commit or a rollback, and at no other point of an open one (`pager_end_transaction` and `zeroJournalHdr` in `src/pager.c`). [Pull request 1219](https://github.com/aidenlx/zotlit-repo/pull/1219) has a probe of each VFS call.

- With `journal_mode = memory` or `off`, the page store sees no journal, and the commit point is `SQLITE_FCNTL_COMMIT_PHASETWO`. A commit that fails there drops the changes, but SQLite keeps the changed pages.
- A commit that fails at the end of the journal fails that end: the journal stays whole, and SQLite rolls back from it.
- After the end of the journal, SQLite can make the file smaller. That write is not part of the commit, so its failure gives no error.
- A write that gives a page the bytes of the last commit, as a rollback does, removes the change of that page. So a rollback writes no chunk for it.

No database can go into WAL. `xWrite` refuses a write of 2 to byte 18 or 19 of page 1, so `journal_mode = wal` answers `SQLITE_IOERR_WRITE`.

## Spill and staged segments

A transaction whose changed pages pass `spillBytes` writes its oldest ones as staged segments: rows of `page_store_segments`, or of `page_store_wiped_staged` for [a wiped file](#a-wiped-file), each up to 256 KiB of pages before their encoding. A commit whose encoded chunks pass `commitBytes` stages them first, in segments of up to 64 KiB of encoded chunks. A read of one chunk of a segment walks the overflow pages in front of it, so a longer segment costs each such read more.

- The commit is one block of the thread. [A prepared commit](#a-prepared-commit) keeps it short.
- A chunk that is staged again leaves its last segment. The write of the next segment deletes, in the same transaction, each segment that no chunk needs now, so the new one takes its pages.
- No read of a chunk sees a segment before the commit. The end of the transaction writes the changed chunks and deletes the segments of the file and its journals in one transaction, so a stop before it keeps the last commit.
- `openPageStore` deletes the segments that a stopped transaction left, and keeps those that a move names.
- The key of `page_store_segments` is the number of the segment alone, and the key of `page_store_numbered_chunks` is one integer: the number of the file times 2^32, plus the index of the chunk. In a table `without rowid`, the key and the data are one record, and a seek reads all the data of each row that it compares.
- Each segment gets a number that no other segment had, so a cached slot of a dropped segment is never read again.
- A journal record whose page equals the last commit keeps only its page number and checksum. The other bytes of a journal go to the stored file `<journal>-spill`, which never commits, and count in the limit.

**Cost in billed rows:** one for each changed chunk, and one when the file size changes. A spilled transaction adds one row to write and one to delete for each segment, and one read for each spilled page that SQLite reads again. A prepared commit adds the same two for each of its segments, and two for its move. `src/workerd.test.ts` counts the rows of a build with no spill in Miniflare, as Cloudflare bills them.

## A prepared commit

A host that answers readers beside a large transaction does the work of its commit in steps, and lets calls in between them:

| Step                                      | What it writes                                                                                                                              | What a read gets                                | After a stop                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------- |
| `prepareCommit()`, until it gives `false` | 256 KiB of encoded chunks in some staged segments, or the delete of the segments that these ended                                           | The last commit, through a read-only connection | The last commit                             |
| The commit of SQLite, one transaction     | One row of `page_store_moves` for each segment, the chunks that changed after their preparation, and the file size                          | The new commit                                  | The last commit, or the new one             |
| `moveCommitted()`, until it gives `false` | The chunks of some segments (a quarter of `spillBytes`) to their rows, and the delete of these segments and their moves, in one transaction | The new commit                                  | The new commit, and the moves that are left |

- A move names the places of the chunks in a segment. A read of a chunk with a move takes it from the segment, because it is newer than the chunk row. So the marks of the commit are its commit point.
- The next commit of a file first does the moves that are left. A host calls `moveCommitted()` before its first write after a start, so that this is no long block.
- The segments that are left of the spill go in the same steps, not in the commit. Where the host has `auto_vacuum` `full`, the commit that deletes them also moves pages into their place.
- A transaction with at most 256 changed pages and no spill is not prepared, and neither are the pages that SQLite keeps in its own cache to the commit.
- [A wiped file](#a-wiped-file) gets no moves: its commit writes the chunks and deletes the segments.

## A wiped file

A delete of a row leaves its bytes in the pages of the object, and a Durable Object refuses `pragma secure_delete`, `pragma auto_vacuum` and `vacuum`. So `durableObjectRowStore` takes a `wipedFile`. That file and its journals have two tables of their own, `page_store_wiped_chunks` and `page_store_wiped_staged`, and each delete there first writes zeros over the bytes.

What SQLite does with a free page depends on `auto_vacuum`, which the host sets:

| Host                                  | SQLite | `auto_vacuum` | A free page after the commit                                                    |
| ------------------------------------- | ------ | ------------- | ------------------------------------------------------------------------------- |
| Cloudflare, measured on 2026-12-26    | 3.56.0 | `full`        | SQLite moves the last pages of the file into the free ones and cuts the end off |
| Local workerd, measured on 2026-12-26 | 3.54.1 | `none`        | It stays in the file with its last bytes, and `databaseSize` does not count it  |

A move copies a whole page, so it takes zeros along as it takes text. In both modes, a page that stays in use keeps the old bytes that no row covers. So the zeros must reach each byte before SQLite frees or reuses its place. Four rules make that true:

1. **An update to a value of the same length writes over the old one** (`btreeOverwriteCell` in `src/btree.c`). So each chunk has a slot of one fixed length, with the length of its data in the first 4 bytes. A slot that a smaller file no longer uses stays, with zeros.
2. **A new row at the end of the table moves no other row to another page** (`balance_quick`). So the slots are made in the order of their index.
3. **The first split of a table does move rows**, and leaves a copy in its first page. So four rows of zeros, with IDs below 0, make that split before a chunk comes.
4. **SQLite does not write a changed page that the same transaction frees, unless a savepoint is open** (`sqlite3PagerDontWrite` in `src/pager.c`). `transactionSync` of workerd opens a savepoint, so each delete runs inside `transaction` of the row store. A step of `prepareCommit()` only adds a segment. The commit or the rollback deletes all segments of the file together, with zeros first, inside `transaction`.

What the tests and the measurement prove:

- **`src/wiped-file.test.ts`** runs the row store over a SQLite file of Node with `auto_vacuum` `none`, `full` and `incremental`, and reads the raw file after a delete. In `none` and `incremental` it fails when rule 1, 2 or 3 is broken. In `full` it fails when rule 1 or 3 is broken: the pages that a break of rule 2 leaves behind are free, and `full` removes them. The storage of the test opens the savepoint of rule 4 itself. Without it, the test fails in `none` and `incremental`, but the test does not check that each caller uses `transaction`.
- **`apps/cloud-replica/src/pdf-texts.test.ts`** reads the file of local workerd after a purge, so it covers the whole engine, with `none` only.
- **On Cloudflare**, no test reads the file. On 2026-12-26, an export of the object with `cf durable-objects export` after a purge of 1,000 texts held 0 of 28,036 samples of 12 bytes.

**Not covered:** `deleteStaged` writes zeros over the segments of one name, and its delete can move a segment of another name that still holds text. When the segments of the file and of its journal alternate, a copy can stay in a free page in `none` and `incremental`, and in `full` in a page that another row takes in the same transaction.

**Cost:** each write of a chunk is one more billed row for a new slot, and a delete writes all bytes of the file. Delete the end of a large file in steps, with a wait for the confirm after each one.

## Memory

The host sets `cacheBytes`, `spillBytes` and `commitBytes` as shares of its budget (the Replica: `apps/cloud-replica/src/limits.ts`). During a commit, the memory is `spillBytes`, the journal records, one segment and `commitBytes`. `takeCounters().heldPeakBytes` gives the peak of the changed pages and the memory files. The held store holds at most two times its limit and one chunk.

`spillBytes` bounds the changed pages and the journals in the journal modes delete, truncate and persist. It does not bound:

- **Temporary files:** a temporary table, a sort, and the copy that `VACUUM` makes. The Replica runs no `VACUUM`.
- **Journals that SQLite keeps in its own memory**, with `temp_store = memory` or `journal_mode = memory`. In the second case the changes of a rolled-back transaction also stay until the next commit. The Replica sets `temp_store = file` and `journal_mode = truncate`.
- **A statement journal while two stored files have an open write transaction:** the page store cannot tell which file it belongs to. The Replica writes to its file of PDF texts only while no sync of the library runs.
- **The map of staged chunks, and after a prepared commit the map of the moves:** about 116 B of heap for each chunk of the file, 2.8 MiB for a copy of 100,000 items.
- **The record index of the journals:** up to 39 B of heap for each page of the file, 3.6 MB for a copy of 100,000 items.
