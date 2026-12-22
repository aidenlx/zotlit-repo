# Tracking the upstream Zotero schema

ZotLit reads each layout from `userdata` 125 (Zotero 9) to the newest one (`SUPPORTED_SCHEMA_VERSIONS`). `generate:queries` checks each `.sql` file on the newest and the oldest layout.

## The `version` table

Zotero stores per-subsystem version counters in a single `version(schema TEXT PK, version INT)` table. Defined in `zotero/resource/schema/userdata.sql` and accessed exclusively through `Zotero.Schema.getDBVersion(schema)` / `_updateDBVersion(schema, version)` in `chrome/content/zotero/xpcom/schema.js`.

| `schema` key    | What it tracks                                                                                 | Affects DDL?  |
| --------------- | ---------------------------------------------------------------------------------------------- | ------------- |
| `userdata`      | Last applied step in `_migrateUserDataSchema`. Tables/columns/indexes/FKs.                     | **Yes**       |
| `system`        | `system.sql` — itemTypes/fields/creatorTypes table structure (rows are reseeded each upgrade). | Rarely        |
| `triggers`      | `triggers.sql` — FK-emulating triggers.                                                        | Triggers only |
| `compatibility` | Bumped manually when a step breaks older clients. Coarse "breaking change" flag.               | Indirectly    |
| `globalSchema`  | Bundled `schema.json` (item type definitions). JSON content, not SQL.                          | No            |
| `delete`        | `deleted.sql` cleanup migration progress.                                                      | No            |
| `repository`    | Unix ts of last successful translator/style repo update.                                       | No            |
| `lastcheck`     | Unix ts of last _attempted_ repo check.                                                        | No            |
| `translators`   | mtime of bundled translators dir (skip-reinstall optimization).                                | No            |
| `styles`        | mtime of bundled CSL styles dir.                                                               | No            |

Only `userdata` matters in practice. `system` and `triggers` are worth a glance but rarely move.

## How Zotero migrates

### SQL file headers carry the canonical version

Each `.sql` file in `zotero/resource/schema/` starts with `-- N` on line 1. `_getSchemaSQLVersion(schema)` parses that integer (`schema.js:2160`).

```
userdata.sql  -- 125
system.sql    -- 32
triggers.sql  -- 18
```

### Fresh DB: `_initializeSchema()` (`schema.js:2209`)

Runs `system.sql` → `userdata.sql` → `triggers.sql` as raw `executeSQLFile`, then writes the three header versions into `version`, applies the bundled global schema, inserts the user library, and stamps `compatibility = _maxCompatibility`.

### Existing DB: `updateSchema()` (`schema.js:92`)

1. Read `userdata` and `compatibility` from the DB.
2. If `compatibility > _maxCompatibility` → throw `IncompatibleVersionException` (DB is from a newer Zotero).
3. If `userdata < SQL header version` and not a "minor" upgrade → forced backup of the DB.
4. In a single transaction:
   - `_updateSchema('system')` — re-runs `system.sql` if its header advanced (system tables are mostly idempotent reseeds).
   - `_migrateUserDataSchema(fromVersion)` — see below.
   - `_updateSchema('triggers')` — re-runs `triggers.sql` if its header advanced.
   - `_updateCustomTables()` — rebuilds the `*Combined` views.

### `_migrateUserDataSchema` (`schema.js:2739`) — the only place tables/columns change

Imperative, hand-coded ladder:

```js
for (let i = fromVersion + 1; i <= toVersion; i++) {
  if (i == 80) {
    /* DDL for step 80 */ await _updateCompatibility(1);
  }
  if (i == 81) {
    /* DDL for step 81 */
  }
  // ...
  if (i == 125) {
    /* DDL for step 125 */
  }
}
await _updateDBVersion("userdata", toVersion);
```

Each step block is the diff from `i-1` to `i`. Some steps call `_updateCompatibility(N)` to bump the breaking-change counter (currently up to 7). Steps below 76 are unsupported (Zotero refuses to upgrade pre-2.1 DBs).

There is no down migration. Zotero is upgrade-only.

## When `userdata` advances

1. Read the `if (i == N)` blocks of `_migrateUserDataSchema` between the old and the new version.
2. Make `packages/scripts/lib/fixture/pristine-zotero.sqlite.gz` again from a new profile of that Zotero.
3. Add each new column of a table to `COLUMNS_AFTER_USERDATA_125` in `packages/db-testing/src/scenario/index.ts`, which makes the oldest layout from the newest one.
4. Set the new version in `SUPPORTED_SCHEMA_VERSIONS` and, when the Web Library Replica gets the column too, in `src/replica/schema.ts`.
5. Run `pnpm --filter @zotlit/db generate:queries`. It names each statement that does not fit one of the layouts. Then run the tests of the package.
