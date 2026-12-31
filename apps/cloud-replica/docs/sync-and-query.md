# Syncs, queries and erases in the object

`step()` in [`src/lifecycle.ts`](../src/lifecycle.ts) and its test give each transition. This page holds the behavior of workerd and Cloudflare that the code answers to, and the rules that follow from it.

## The clock and the alarms

- The clock does not move while a turn runs. It moves only by the length of a wait, so no time slice ends inside a turn, and no deadline or timer in the object stops a query.
- workerd drops an alarm that a handler sets to the time of that handler, and sometimes one that it sets to the current time. So each alarm is 1 ms after the later of the clock and the alarm before it.
- While the handler of an alarm runs, `getAlarm()` gives no alarm.
- An alarm can still be lost ([issue 1289](https://github.com/aidenlx/zotlit-repo/issues/1289)), and the object has no other timer. So each valid `sync`, `status`, `query`, `values`, `schema`, `read` or `searchPdfPages` call checks the wakeup and sets a lost alarm again. A due alarm stays for `ALARM_LOST_AFTER_MS`, because its handler can still start.
- Only an alarm takes the wakeup: a call never starts a slice itself. An alarm in a slice only answers, so a late one opens no second slice.

## The slices of a sync

A sync runs in slices, one alarm each, so that no alarm passes the wall time and the CPU limit of one invocation. A slice admits no new work after a bound of `SLICES`; the work in flight then ends. At its end the object writes the held commits, sets the next alarm, and only then answers the alarm.

- A slice did work when Zotero answered with data, a row was read or written, or the progress changed. After `SLICES.slicesWithoutProgress` slices with no work, the object asks the source to stop, and the sync ends `failed`.
- The source refuses that stop while it applies a download or builds the search index. The slices then continue, and after two times that count the object stops itself.
- The API key is in memory only, so a stop of the object (a CPU, memory or storage limit, a deploy, `ctx.abort()`) ends the sync `failed`. After a stop in a first sync or a rebuild, the next `sync` call continues from the last write: the last slice, or the last held commit that passed `HELD_LIMIT_BYTES`. After a stop in an update of a finished copy, it downloads each change since that copy again, because `runPass` of `@zotlit/web-library` clears the inbox at its start.

## The confirm of a write

A write holds the output gate until a return to the event loop waits for its confirm. After `OUTPUT_GATE_TIMEOUT_MS` Cloudflare resets the object.

- The yield of Effect (`setImmediate`) is not such a return. `ctx.storage.sync()` is.
- A write of no row holds the gate too, such as a delete that finds nothing.
- So while a write waits for its confirm, the sync waits for `ctx.storage.sync()` before a request to Zotero, at each pause of the apply and of the index build, before the commit of an apply, and at the end.
- No wait can cut one step, such as one `create index` or the delete of an old copy. The largest step sets the size of a library that a slow host can sync, so keep a new step small. [Pull request 1269](https://github.com/aidenlx/zotlit-repo/pull/1269) has the sizes.
- In `blockConcurrencyWhile`, where the effects of the start run, `ctx.storage.sync()` does not settle. Do not wait for it there.
- When an effect, a commit, a write or a confirm fails, the object calls `ctx.abort()` and starts again from its last write.

## Reads

- A read takes its reader in the order of the effects, so an erase waits for each read that started before it. To close a source, the object first stops the sync and then waits for the readers, so an erase never waits for a request to Zotero.
- A read first takes a short borrow of the copy for the library size (`librarySizeOf`), and returns it. Then it borrows the copy one time for the answer, and keeps that borrow to the end of the answer. A commit waits for the readers and lets no new one in, so a second borrow inside that one would wait for the commit, and the commit for the read.
- The store of `@zotlit/zotero-reads` makes a reader wait while it is `loading`, because the plugin opens it with a sync. The Replica opens it with no sync, so nothing would end that wait: a read asks the store first, and answers `source-unavailable` when it holds no committed copy.
- No read rejects. A defect answers `internal-error` with no part of the query, and the detail goes to the log.

## The stop of a query

The clock of the caller moves, so ZotLit Cloud stops a query with `cancel(id)` after `QUERY_TIME_LIMIT_MS`.

- During the apply of a later sync, a read gets the last commit through a second, read-only client. The store makes readers wait only from the last step of the apply to the end of the commit. That commit is short: the encoding of its chunks is done before it, and their move to their rows after it, before the build of the search index (["A prepared commit"](../../../packages/page-store/README.md#a-prepared-commit)). The next sync does the moves that a stop left. A first sync and a rebuild have no complete copy to read beside them.
- A call gets in only at a pause, and a pause must be a timer of 0 ms: on Cloudflare a microtask lets no call in. A read pauses after `QUERY_PAUSE_STATEMENTS` statements or half of its work allowance. The statements of a word search have no pause between them: the longest search took 0.5 s in local workerd at 55,370 items.
- The evaluator stops at `QUERY_WORK_LIMIT` between two pauses, and the whole read at `INVOCATION_WORK_LIMIT`. The count charges the evaluator and not the reads of SQLite, so a read of a large library can run past it. The last bound is then `INVOCATION_CPU_MS`, where Cloudflare resets the object and a running sync ends `failed`.

## The PDF texts

The PDF texts are in a second database file of the page store, `/pdf-text.sqlite`. One row of `pdf_text_state`, with the `syncId`, tells that the user turned them on.

- **Item IDs:** a download of the whole library gives each item a new ID. So `cloudPdfHolder` holds each attachment by its library ID at zotero.org and its key, and `match` makes the rows of `pdfFile` from it: after each sync that leaves a copy, and before the first use of the file after a start, because the object can stop between the commit of the library and the match. `match` also forgets each attachment that the copy does not have, and then each text with no attachment.
- **A replaced PDF:** the texts of a file belong to an attachment only while the `md5` of the file is the one that the copy has (`findPdfAttachments`), so a sync that brings a new file removes the text of the earlier one, and `missingPdfTexts` names the new file. An attachment with no `md5` in Zotero (a linked file, or a file that Zotero did not sync) keeps the text of the last upload.
- **Order:** a call that writes a text runs its whole work in the order of the effects. During a sync it answers `busy`, because the page store does not bound a statement journal while two files have an open write transaction, and because a wait for the library there would hold the effect that opens the next slice.
- **The index:** the pages of an uploaded text come into the search index in slices of their own, in the one alarm of the object, after the upload, after a sync, and when the file opens with a text of an earlier tokenizer or page rule. A slice ends at `INDEX_SLICE_ROWS`, and counts only the rows of its own steps: with the rows of the searches beside it, searches without a pause end each slice before it writes a page. It keeps nothing for the next one, because each step of `settleTexts` commits its pages and a new run goes on after them. The status stays that of the last sync, so uploads and queries go on between two steps. A sync, a purge or an erase ends the slice at its next step, and the index goes on after the sync. A stop of the object in a slice leaves its alarm, so an alarm of an idle object with a copy opens a slice.
- **A read of the texts** (`searchPdfPages`, `read`, or a `query` with `search-in`) has one borrow of the library for its whole job, and runs outside the order of the effects. During a sync it answers from the copy before the sync. It has no text (`busy`) when the sync already serves a new download of the library and `match` did not run yet: `pdfTextMeta.matchedGeneration` holds the generation of the library file that `pdfFile` has the item IDs of.
- **No outline is made:** `read` gives the bookmarks that the file holds. For a PDF with none it answers `no-outline`.
- **An upload is decoded** before the object keeps it, with the decoder of the index. A part that the index cannot decode would stop each slice and, with it, the object. The object also refuses a record of more than `MAX_INDEXED_PAGES` pages. The index reads the parts of a record as it needs them, and holds two decoded parts at most. What still grows with the PDF is small: the label and the places of the left-out lines of each page, each word that a line end divides, and the count of each word.
- **The purge:** `endPdfTexts` deletes the row, waits for each read of the texts that already has the library (one that still waits for the library can need the next slice of a sync, which comes after the purge), then writes zeros over the file from its end, in steps of `WIPE_STEP_BYTES` with a wait for the confirm after each one, and then deletes the file. A start that finds the file and no row does the same work again, after `blockConcurrencyWhile`, because the wait does not settle in it. The purge also runs during a sync. No byte of a text stays in the storage of the object: ["A wiped file"](../../../packages/page-store/README.md#a-wiped-file) tells why a delete alone leaves them. The restore points of Cloudflare keep them for up to 30 days.
