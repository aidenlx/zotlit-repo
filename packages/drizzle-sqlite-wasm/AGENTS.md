# @zotlit/drizzle-sqlite-wasm

## Where a change goes

- `src/session.ts` — the Drizzle session; it follows the `sql-js` session of Drizzle 1.0.0-rc.6 (`drizzle-orm/src/sql-js`, `node-sqlite`).
- `src/codecs.ts` — the integer and blob codecs, those of the Drizzle `node-sqlite` driver, so a query reads the same values as the Node client of `@zotlit/db`.
- `src/errors.ts` — every error that leaves the package, other than a wasm compile or link error at load, is a `SqliteError` or a `StorageError`.

## Rules

- The SQLite Engine of the Resource Pack (`packages/search-tokenizer/libraries/sqlite-engine.wasm`) runs under this glue. A version change of `@sqlite.org/sqlite-wasm` needs an engine built from the same SQLite version (`packages/search-tokenizer/sqlite/provenance.json`); `src/worker/replica-driver-wasm.test.ts` of `@zotlit/zotero-reads` fails when they differ.
- A caller keeps each SQL text constant, because the connection holds one compiled statement for each text for its life.
- When this package joins the sources that the release ESLint reviews, that config needs the `no-implied-eval` exception of `src/sqlite-wasm.ts` too.
