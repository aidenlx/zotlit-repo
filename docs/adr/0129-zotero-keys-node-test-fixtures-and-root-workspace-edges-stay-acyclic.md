# Zotero keys, Node test fixtures, and root workspace edges stay acyclic

Package boundaries keep `@zotlit/db` driver-neutral (usable in a mobile SQLite-WASM Worker), keep the Turborepo package graph acyclic, and keep the root `package.json` free of workspace dependencies so `--affected` selects only changed packages and their dependents.

## Decision

- **Zotero key grammar lives in `@zotlit/zotero-types`.** `./keys` holds `isItemKey`, `formatIndexedKey`, `parseIndexedKey`, `isIndexedKey`, and `ParsedIndexedKey`; `./uri` holds `zotero://` links needing only a key. `zotero-types` imports no workspace package. `itemUri` and `itemWebUrl` stay in `@zotlit/db` because they depend on account resolution.

## Considered Options

- **Keep workspace dependencies (`@zotlit/config`, `@zotlit/scripts`, apps) in root `package.json`**: Turbo treats root dependency edits as affecting every package. Dropped in spec #122 (#188) by removing all workspace dependencies from the root manifest.
- **Let `@zotlit/db-testing` depend on `@zotlit/db`**: creates a cycle with `@zotlit/db`'s own tests, which Turbo rejects.
- **Move message catalogs into `packages/messages`**: unnecessary once `affectedUsingTaskInputs` tracks root catalog files directly.
