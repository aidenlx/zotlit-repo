# Zotero keys, Node test fixtures, and root workspace edges stay acyclic

Package boundaries keep `@zotlit/db` driver-neutral (usable in a mobile SQLite-WASM Worker), keep the Turborepo package graph acyclic, and keep the root `package.json` free of workspace dependencies so `--affected` selects only changed packages and their dependents.

## Decision

- **Zotero key grammar lives in `@zotlit/zotero-types`.** `./keys` holds `isItemKey`, `formatIndexedKey`, `parseIndexedKey`, `isIndexedKey`, and `ParsedIndexedKey`; `./uri` holds `zotero://` links needing only a key. `zotero-types` imports no workspace package. `itemUri` and `itemWebUrl` stay in `@zotlit/db` because they depend on account resolution.
- **`libraryViewUri` lives in `@zotlit/protocol`.** Sits beside `parseShowInLibraryProtocolQuery`; `@zotlit/db` reads it from `@zotlit/protocol` for `zt.librarylink`, so `@zotlit/protocol` never depends on `@zotlit/db`.
- **Node-only database fixtures live in `@zotlit/db-testing`.** Depends on `@zotlit/zotero-types` only. Tests (including `@zotlit/db`'s own tests) dev-depend on it and pass their driver factory into `openScenarioDatabase(connect, options)` so the package graph stays acyclic. `makeItem` stays in `@zotlit/db/item-fixture` with no Node APIs.
- **Root `package.json` holds no workspace dependencies.** Root config files and `zotlit-query` evals reach `@zotlit/config` and `@zotlit/scripts` by path, so editing one workspace package never marks every package affected.
- **`--affected` reads task inputs.** `turbo.json` sets `futureFlags.affectedUsingTaskInputs`, and tasks that read root message catalogs (`messages/`, `project.inlang/`) list them in `inputs`.

## Fixture and driver contracts

- Query tests can build the shared hand-written table subset; scenario tests copy the pristine Zotero 10 database (in memory by default, or in a disposable temporary directory for file-based tests) so Zotero supplies lookup tables, triggers, and foreign keys. Seeds resolve lookups by name, identify cross-library rows by Indexed Key, and bind SQLite INTEGER values as `bigint`.
- Optional lowest-layout tests (`ZOTLIT_SCENARIO_LAYOUT`) drop normalized columns (migration 126) and client version columns (migration 129) and stamp userdata 125 / compatibility 7. The pristine template path resolves relative to the workspace package without adding a package edge back to `@zotlit/scripts`. A failing client factory releases the connection and directory.
- Statement and compile counters wrap preparation before the first query. The bulk library stays separate from the small exact-row scenario (which covers field aliases, custom-name collisions, date precision, case-sensitive tags, repeated leaf collection names, trashed ancestors, identical bare keys across libraries, and trashed child rows).
- The driver conformance suite imports no `node:*` modules so it runs identically against Node SQLite and SQLite-WASM in a Worker.

## Considered Options

- **Keep workspace dependencies (`@zotlit/config`, `@zotlit/scripts`, apps) in root `package.json`** (former ADR 0085): Turbo treats root dependency edits as affecting every package. Dropped in spec #122 (#188) by removing all workspace dependencies from the root manifest.
- **Let `@zotlit/db-testing` depend on `@zotlit/db`**: creates a cycle with `@zotlit/db`'s own tests, which Turbo rejects.
- **Move message catalogs into `packages/messages`**: unnecessary once `affectedUsingTaskInputs` tracks root catalog files directly.

## Consequences

- Non-test `@zotlit/db` source imports `node:*` only in `src/client/node.ts` and `src/lib/zt-path.ts`.
- A change to any single workspace package selects only that package and its dependents in `pnpm verify`.
