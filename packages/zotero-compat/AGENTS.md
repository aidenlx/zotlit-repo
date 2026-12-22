# @zotlit/zotero-compat

The functions that reproduce a value that the Zotero client computes from a record, and the client data that they read. The importer of the Web Library Replica (`@zotlit/db/replica`, `src/replica/{normalize,writer}.ts`) calls them and keeps the SQL. This package is the one place to compare ZotLit with the Zotero client: its tests are the compatibility record.

- The reference is zotero/zotero at commit 213b0d7d7 (AGPL-3.0; `NOTICE` names each derived file). Its `chrome/content/zotero/xpcom/utilities` is the submodule zotero/utilities at commit 4051881d5.

## Map

- `src/provenance.ts`: for each function export, the client function that it reproduces, the Zotero tests that its cases come from, and its local test.
- `src/known-differences.ts`: each accepted difference from the client. The values that the client refuses and the replica stores are importer policy: see the [database guide](../db/AGENTS.md), Web Library Replica.

## Update to a new Zotero version

Run `pnpm --filter @zotlit/zotero-compat update-client <ref>`. It vendors the client files at the new commit, regenerates the tables, runs the tests of this package and of `@zotlit/db`, and prints each port to compare and what to do with a case that fails.
