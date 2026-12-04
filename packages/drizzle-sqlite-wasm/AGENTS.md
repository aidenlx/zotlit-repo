# @zotlit/drizzle-sqlite-wasm

A Drizzle SQLite database in the synchronous result mode over the object API (oo1) of `@sqlite.org/sqlite-wasm`. The package is generic: it knows no schema and no Zotero, ZotLit or Obsidian module; a caller gives its own relations (`@zotlit/db/client/wasm` gives the Zotero ones).

The package is in the Worker zone (`zotlit.layer: "worker"`): web APIs only. Tests run in Node.

## Where a change goes

- `src/sqlite-wasm.ts` — the load (`loadSqliteWasm`), the storages (`memory` and `opfs-sahpool`), the open, import, export and removal (a removal also deletes the file's `-journal` and `-wal`). The exported types there are the interface.
- `src/session.ts` — the Drizzle session; it follows the `sql-js` session of Drizzle 1.0.0-rc.6 (`drizzle-orm/src/sql-js`, `node-sqlite`).
- `src/codecs.ts` — the integer and blob codecs, those of the Drizzle `node-sqlite` driver, so a query reads the same values as the Node client of `@zotlit/db`.
- `src/errors.ts` — every error that leaves the package, other than a wasm compile or link error at load, is a `SqliteError` or a `StorageError`.

## Invariants

A change keeps each of these; the named case of `src/sqlite-wasm.test.ts` holds it.

- The package never fetches the wasm and never falls back from `opfs-sahpool` to memory storage on its own ("gives a typed error when opfs-sahpool cannot open").
- The load turns off the `opfs` VFSes and runs one load at a time, because the engine reads its configuration from a global ("loads three times at once with no line on the console").
- The `jit` probe needs `new Function`, so `no-implied-eval` is off for `src/sqlite-wasm.ts` in `oxlint.config.ts`; the release ESLint needs the same exception when this package joins the reviewed sources.
- The SQLite Engine of the Resource Pack (`packages/search-tokenizer/libraries/sqlite-engine.wasm`) runs under this glue. A version change of `@sqlite.org/sqlite-wasm` needs an engine built from the same SQLite version (`packages/search-tokenizer/sqlite/provenance.json`); `src/worker/replica-driver-wasm.test.ts` of `@zotlit/zotero-reads` fails when they differ.
- The connection holds one compiled statement for each SQL text, prepared or not, for its life ("holds one statement for each SQL text for the life of the connection"); `renew` keeps them, and `import` and `close` finalize them. A schema change (`create`, `drop`, `alter`, or a `pragma` assignment) is finalized after its first run and held from its second run, so one-time schema work leaves no program in the Engine heap ("finalizes a schema change after its first run and holds it from its second run"). A caller keeps each text constant, so the set stays as small as the code's texts. `run` runs one statement through this set; `exec` compiles a script each time.

## Tests

`src/sqlite-wasm.test.ts` runs `describeDriverConformance` from `@zotlit/db-testing/conformance` on memory storage with the real wasm. `vitest.config.ts` resolves `@sqlite.org/sqlite-wasm` to its browser build, the build that a Worker bundle gets. Node has no OPFS: without it `opfs-sahpool` fails with `StorageError` `reason: "unavailable"`.
