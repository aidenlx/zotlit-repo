# @zotlit/plugin-services

## Test fixtures

- `__fixtures__/` — test support for this package and its consumers. `platform-settings.ts`, `view-atoms.ts` and `setting-tab.ts` hold this package's own slices, view services and tab only, so only this package's tests import them.

## Settings

The settings are one flat key→value map, built from slices. A slice (`settingsSlice` in `core/settings/slice.ts`) holds the keys one owner keeps, their schemas and their defaults, and lives beside its owner. The type of every key comes from `SettingsRegistry` (`core/settings/schema.ts`): its base holds the log slice, which every host keeps, and each other slice, this package's and each feature's, registers itself by declaration merging in its own file. A key exists only in a program that holds its slice, so a module that reads a key and imports nothing from its slice imports it as a type: `import type {} from "#core/attachment-import/settings.ts";`. The host composes the same slices into the `SettingsDefinition` that it gives `PluginSettings`, with the migrations of its `data.json` history (`apps/obsidian/src/obsidian/settings/`). A feature adds a key to its own slice; it never adds one here. A default that depends on the host, such as a folder path, is null in the slice and the consumer resolves it, so synced settings hold no machine-specific value. Obsidian unload is synchronous, so the store leaves the Promise of its last write on the shared host object, and the next load awaits it.

## File menu

`registerFileMenu` (`obsidian/file-menu.ts`) is the one `file-menu` listener of a host. It resolves the context of a file once per menu (`file`, `source`, `leaf`, `itemKey`, `noteKey`) and calls the features' file segments in the host's `fileMenu` order, which is the row order inside each section; a folder takes the segments of the host's `folderMenu` list. A feature's `onload` answers its segments by name. In tests, `fileMenuHandler(segments, frontmatter)` (`__fixtures__/file-menu.ts`) drives the real listener.

## Setting tab

A settings page or row with one owner lives with its feature, beside the settings slice it shows. The feature gives the page by id in its `settingTab.entries`; the host's `settingTab` list places each id (`top` for top-level items, `pages` for sub-pages, in order), and the plugin shell builds the tab. A page that shows rows of several features holds a slot, `ctx.slot(id)`, with the id added to `SettingTabSlots` by declaration merging: the page's owner exports its slot ids as a constant beside the page (`citationsPageSlots`), so the filler's program reads the declaration, and each filler gives its rows in `settingTab.slots`. The host holds no page. A row whose presence depends on state adds a stream to `settingTab.rebuild`.

- **Add a setting.** Add the key to the owner's slice (a new slice also goes in the feature's `settings`), add the row to the owner's page or to the slot of the page that lists it, and bind a declarative `control` to the key: the shell's control store reads and writes the settings store. A control key that is not a stored key, such as a Profile binding, needs a `ControlCodec` in the owner's `settingTab.controls`.
- **Add a page.** Write its builder, `(ctx: SettingTabContext) => SettingDefinitionItem[]`, beside the owner's slice, add it to `settingTab.entries` under a new id, and place the id in the host's `settingTab.pages`.
- **Migrate.** A new key in a slice that the host has stored before needs no migration; a renamed or moved key needs one in the host's settings migrations. When upgraded users must keep the old behavior of a changed default, the migration writes the old default into their data, and a fresh install gets the new default (versions 7 to 8 and 8 to 9). The versionless (v0) migration keeps the Literature Note and template folders even when they equal a default, so the user's vault layout stays the same. It leaves the embedded filename template behind: that template uses the `it` vocabulary, and the engine reads vault templates with `zt`.

## Tests

A suite that needs the settings store takes `platformSettings` from `src/__fixtures__/platform-settings.ts`; a fixture that a host's tests also use takes the definition from its caller.
