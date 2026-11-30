# Replica staging

The sync of `@zotlit/web-library` stages its downloads in `replicaSync*` tables of the replica file (`src/replica/sync-tables.ts`), and `applyStagedSteps` moves the finished passes into the Zotero tables. Keep these rules in `src/replica/sync-store.ts` and the apply:

- The first apply records the language it parses dates in (`replicaSyncMeta('zoteroLocale')`), and a later apply in another language fails, unless the staging replaces the whole replica (`replacesLocale`, a rebuild).
- A library that the key no longer reads is staged as `remove`; the apply removes a group's rows and clears the personal library, which keeps its `libraries` row at version 0.
- Each pass records the key's note permission and whether it is a rebuild, and the apply commits the permission with the library version. A download reuses a staged pass only when both equal the present sync's, and sets each complete pass back to downloading, so the apply takes only the passes that the present sync completed (`reconcileStagedLibraries`).
- The apply of a rebuild pass first clears the committed objects of its library and then applies the staged pass, so it writes what a fresh build of the same staged state writes (local IDs included); an incremental pass keeps the last good row of an object it skips or defers.
- The read times of group attachments come from the personal library's `lastRead_g` settings, which the apply keeps in `replicaSyncReadTimes` and writes to every group attachment at the end of each apply, so an attachment that arrives after its setting gets its read time.
- `ensureSyncTables` adds the columns and the read-time table that a replica file made before them lacks.
- Each library result says whether readers can see its change (`changed`).
- An object that `applyRecords` defers stays staged for the next pass of its library; a skipped one waits for a newer vocabulary.
- The staging keeps its rules at each step, rollback and stop: `stagingViolations` of `@zotlit/db/replica/staging-invariants` (`src/replica/__fixtures__/staging-invariants.ts`) names each rule, `src/replica/staging-invariants.test.ts` holds each one, and the suites of `@zotlit/web-library` and `@zotlit/zotero-reads` run it after each step.
