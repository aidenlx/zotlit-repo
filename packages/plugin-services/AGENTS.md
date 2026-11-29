# @zotlit/plugin-services

The platform services for ZotLit features and the shared services used by ZotLit Reader: the plugin settings, logging, the Language Pack, the Zotero preferences, the Local Server and the Zotero Local API, the database actions, the Held Read client (`QueryClients`), Library Scope, the item search (`ItemLookup`), the library source with the Zotero online library (`LibrarySource`, `obsidian/library-source/`), the Note Index, the Use Ledger, the Managed Binaries and the Chinese Segmenter, and the attachment resolver and Attachment Import. The terms are defined in the Obsidian Plugin glossary (`apps/obsidian/GLOSSARY.md`).

This package imports no feature: the features (`@zotlit/annotations`, `@zotlit/citations`, `@zotlit/notes`, `@zotlit/template-workbench`, `@zotlit/query-views`, `@zotlit/library-view`) build on it.

It also holds the setting tab's seam to Effect (`obsidian/setting-tab/effect-tab.ts`, `context.ts`), which every owner's settings rows run through, and the rows of its own services beside them (for example `desktop/database/settings-rows.ts`). `SettingTabServiceRegistry` in `effect-tab.ts` is open: each row's file adds the services it reads by declaration merging.

## Layers

Each layer is one folder of `src/` and one runtime zone ([ADR 0117](../../docs/adr/0117-runtime-zones-are-checked-by-the-module-graph.md)). A new file goes in the folder of what it needs from its host: `core/` is the host-free zone (the DOM, no host module), `obsidian/` the Obsidian zone (the `obsidian` module; it loads on Obsidian Mobile), and `desktop/` the desktop zone (Node and Electron). A layer reaches the layers below it: core ← obsidian ← desktop. The runtime check (`pnpm run lint:runtime-zones`) follows each import, type-only imports included, and fails on reach to a higher zone or to test support. Lint refuses Node built-in imports and the Node globals outside `desktop/`.

- `core/` — host-free: no Node built-in, `obsidian`, `electron`, Obsidian kit, or client and desktop layer of ZoteroReads. A Web Worker loads it. It holds the settings mechanism (`settings/slice.ts`, `settings/schema.ts`) and the settings slices of this package, the tags of the services a desktop host builds (`zotero-pref/service.ts`, `local-server/service.ts`), the Held Read client, and pure helpers.
- `obsidian/` — loads on Obsidian Mobile: the Obsidian API, the Obsidian kit and the ZoteroReads client, and no Node or Electron. The services and their atoms, notices, CLI commands and menus.
- `desktop/` — the desktop host's services over Node: the Zotero preferences read from `prefs.js` (`zotero-pref/layer.ts`), the Local Server's listener (`local-server/layer.ts`), and Attachment Import. Only a desktop host imports it.
- `__fixtures__/` — test support for this package and its consumers. `platform-settings.ts`, `view-atoms.ts` and `setting-tab.ts` hold this package's own slices, view services and tab only, so only this package's tests import them. `setting-tab-harness.ts` binds the tab helpers to the unimplemented services of a program, and `setting-tab-services.ts` holds the platform's part of them; each package's own `__fixtures__/setting-tab.ts` binds the two.

## Settings

The settings are one flat key→value map, built from slices. A slice (`settingsSlice` in `core/settings/slice.ts`) holds the keys one owner keeps, their schemas and their defaults, and lives beside its owner. The type of every key comes from `SettingsRegistry` (`core/settings/schema.ts`): its base holds the log slice, which every host keeps, and each other slice, this package's and each feature's, registers itself by declaration merging in its own file. A key exists only in a program that holds its slice, so a module that reads a key and imports nothing from its slice imports it as a type: `import type {} from "#core/attachment-import/settings.ts";`. The host composes the same slices into the `SettingsDefinition` that it gives `PluginSettings`, with the migrations of its `data.json` history (`apps/obsidian/src/obsidian/settings/`). A feature adds a key to its own slice; it never adds one here.

## File menu

`registerFileMenu` (`obsidian/file-menu.ts`) is the one `file-menu` listener of a host. It resolves the context of a file once per menu (`file`, `source`, `leaf`, `itemKey`, `noteKey`) and calls the features' file segments in the host's `fileMenu` order, which is the row order inside each section; a folder takes the segments of the host's `folderMenu` list. A feature's `onload` answers its segments by name. In tests, `fileMenuHandler(segments, frontmatter)` (`__fixtures__/file-menu.ts`) drives the real listener.

## Setting tab

A settings page or row with one owner lives with its feature, beside the settings slice it shows. The feature gives the page by id in its `settingTab.entries`; the host's `settingTab` list places each id (`top` for top-level items, `pages` for sub-pages, in order), and the plugin shell builds the tab. A page that shows rows of several features holds a slot, `ctx.slot(id)`, with the id added to `SettingTabSlots` by declaration merging: the page's owner exports its slot ids as a constant beside the page (`citationsPageSlots`), so the filler's program reads the declaration, and each filler gives its rows in `settingTab.slots`. The host holds no page. A row whose presence depends on state adds a stream to `settingTab.rebuild`.

- **Add a setting.** Add the key to the owner's slice (a new slice also goes in the feature's `settings`), add the row to the owner's page or to the slot of the page that lists it, and bind a declarative `control` to the key: the shell's control store reads and writes the settings store. A control key that is not a stored key, such as a Profile binding, needs a `ControlCodec` in the owner's `settingTab.controls`.
- **Add a page.** Write its builder, `(ctx: SettingTabContext) => SettingDefinitionItem[]`, beside the owner's slice, add it to `settingTab.entries` under a new id, and place the id in the host's `settingTab.pages`.
- **Migrate.** A new key in a slice that the host has stored before needs no migration; a renamed or moved key needs one in the host's settings migrations.

## Tests

From this package directory, `pnpm exec vitest run src/<layer>/<service>/<file>.test.ts` runs one file. The suites run in Node, with `obsidian` resolved to the mock of `@zotlit/obsidian-kit/vitest`. A suite that needs the settings store takes `platformSettings` from `src/__fixtures__/platform-settings.ts`; a fixture that a host's tests also use takes the definition from its caller. `pnpm --filter @zotlit/plugin-services bench` runs the benchmarks.
