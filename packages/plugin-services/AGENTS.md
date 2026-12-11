# @zotlit/plugin-services

## Test fixtures

- `__fixtures__/` — test support for this package and its consumers. `platform-settings.ts`, `view-atoms.ts` and `setting-tab.ts` hold this package's own slices, view services and tab only.

## Request budget

`src/obsidian/library-source/request-budget.ts` holds the number of Web API requests and stream connections that ZotLit may make, one row for each quantity. `pnpm check:requests` measures each row against the fake API and the fake socket, prints a table, and fails when a value is higher or lower than its budget; the Test step of `pnpm verify` runs the same test. A change that moves a quantity sets its row to the measured value and gives the reason in its pull request. The gate starts the desktop and the Mobile Worker roots with a `send` function over the fake API, as the hosts start them with `requestUrl`. Its global `fetch` sends an `OPTIONS` before each request, as a browser Worker does, so a root that sends through `fetch` fails the `OPTIONS` rows. The fake API records each request whatever its method, and each sync has a row of the requests of other methods (budget 0), so a root that adds a `HEAD` or a `POST` fails it. In the rate-limited sync the fake API answers with `Backoff` and with a 429 and `Retry-After` (`rate-limited-sync.ts` of `@zotlit/zotero-reads`), under the fake timers of Vitest, and a row counts the requests that reach it before a wait ends. The gate does not start the hosts: the budget of the hosts is the `requests` of each host in `apps/obsidian/src/services/zotero-reads/request-transport.test.ts`, the requests by method of one sync of the seed through Obsidian's `requestUrl`, and `rateLimitedRequests` the same for a rate-limited sync, so a host whose `send` adds a request fails it. A change that moves it sets the measured value and gives the reason in its pull request.

## Settings

The settings are one flat key→value map, built from slices. A slice (`settingsSlice` in `core/settings/slice.ts`) holds the keys one owner keeps, their schemas and their defaults, and lives beside its owner. A key exists only in a program that holds its slice, so a module that reads a key and imports nothing from its slice imports it as a type: `import type {} from "#core/attachment-import/settings.ts";`. A feature adds a key to its own slice; it never adds one here. A default that depends on the host, such as a folder path, is null in the slice and the consumer resolves it, so synced settings hold no machine-specific value. Obsidian unload is synchronous, so the store leaves the Promise of its last write on the shared host object, and the next load awaits it.

## File menu

`registerFileMenu` (`obsidian/file-menu.ts`) is the one `file-menu` listener of a host. A feature's `onload` answers its segments by name. In tests, `fileMenuHandler(segments, frontmatter)` (`__fixtures__/file-menu.ts`) drives the real listener.

## Setting tab

A settings page or row with one owner lives with its feature, beside the settings slice it shows. The feature gives the page by id in its `settingTab.entries`; the host's `settingTab` list places each id (`top` for top-level items, `pages` for sub-pages, in order), and the plugin shell builds the tab. A page that shows rows of several features holds a slot, `ctx.slot(id)`, with the id added to `SettingTabSlots` by declaration merging: the page's owner exports its slot ids as a constant beside the page (`citationsPageSlots`), so the filler's program reads the declaration, and each filler gives its rows in `settingTab.slots`. The host holds no page. A row whose presence depends on state adds a stream to `settingTab.rebuild`.

- **Add a setting.** Add the key to the owner's slice (a new slice also goes in the feature's `settings`), add the row to the owner's page or to the slot of the page that lists it, and bind a declarative `control` to the key: the shell's control store reads and writes the settings store. A control key that is not a stored key, such as a Profile binding, needs a `ControlCodec` in the owner's `settingTab.controls`.
- **Add a page.** Write its builder, `(ctx: SettingTabContext) => SettingDefinitionItem[]`, beside the owner's slice, add it to `settingTab.entries` under a new id, and place the id in the host's `settingTab.pages`.
- **Migrate.** A new key in a slice that the host has stored before needs no migration; a renamed or moved key needs one in the host's settings migrations. When upgraded users must keep the old behavior of a changed default, the migration writes the old default into their data, and a fresh install gets the new default (versions 7 to 8 and 8 to 9). The versionless (v0) migration keeps the Literature Note and template folders even when they equal a default, so the user's vault layout stays the same. It leaves the embedded filename template behind: that template uses the `it` vocabulary, and the engine reads vault templates with `zt`.
