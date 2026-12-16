# The settings keep a second copy of data.json and write through the vault adapter

Decided on 2026-12-16, in the fix for a window reload that reset the settings. It extends [ADR 0089](0089-the-platform-services-are-one-layered-package-and-settings-are-slices.md), which gives `PluginSettings` and its slices.

## Context

A window reload during the first save of the settings left an empty `data.json`. At the next start, ZotLit used the default settings and opened the Library View as the only tab.

Obsidian 1.15.1 writes a file in place (`app.js` of 1.15.1):

- **Desktop.** `FileSystemAdapter.write` calls `fs.promises.writeFile` (19140). Node opens the file with `O_TRUNC` and then writes the text. Obsidian writes no temporary file and calls no `fsync`.
- **Mobile.** `CapacitorAdapter.write` calls `writeFile` of the Capacitor Filesystem plugin (61463). The Android APK of Obsidian 1.15.1 holds `java.io.FileOutputStream` and no `AtomicFile` in that plugin, so the write also truncates first. The iOS plugin was not read.
- **Plugin data.** `Plugin.loadData` reads through `Vault.readJson` (124421, 62518). A file that is not valid JSON gives `undefined`, and the settings then use the defaults. `Plugin.saveData` writes through `Vault.writeJson` (124430, 62527), which hides each write error in an empty `catch`.
- **Rename.** `adapter.rename` refuses a target that exists, on desktop (19238) and on mobile (61817).
- **Sync.** Obsidian Sync syncs only `manifest.json`, `main.js`, `styles.css` and `data.json` of a plugin folder (152673).

So a reload, a quit or a power loss during a save can leave a `data.json` that is empty or partial, and no other copy exists.

## Decision

1. **`PluginData` reads and writes `<plugin folder>/data.json` through `app.vault.adapter`.** It does not call `loadData` or `saveData`. The text is the JSON that `Vault.writeJson` writes, with an indent of 2, so Obsidian, Obsidian Sync and other tools read `data.json` as before.
2. **A second copy, `data.json.bak`, is in the same folder.** A save writes the text to `data.json.bak`, and then to `data.json`. Before a write truncates one file, the other file holds a complete copy. While `data.json` can hold a cut write and `data.json.bak` holds the only complete copy, a save writes `data.json` alone.
3. **A load reads `data.json` first.**
   - Missing: no data. The settings use the defaults, so a removed `data.json` still resets the settings.
   - Valid JSON: that data.
   - Not valid JSON: the load reads `data.json.bak`. When it is valid JSON, the load uses it and writes it back to `data.json`. When it is not, the settings use the defaults, as before.
   - A read error of a `data.json` that exists: the load fails. The settings use the defaults in memory and refuse each save, so they do not replace a `data.json` that they could not read. When a read fails with no `ENOENT` code, the load asks `adapter.exists`, because the mobile adapter gives `ENOENT` only for a native message that says "does not exist" (61427).
4. **A failed write reaches `PluginSettings`.** The change stays in memory, and `flush` fails with the error. The settings show one notice for a run of failed saves: "Could not save the ZotLit settings, so your changes last only until Obsidian closes." A save that succeeds ends the run.
5. **Only the test stand-in calls `saveData`.** Tests that give a `loadData` and `saveData` pair in place of `data.json` use `layerPluginDataOf` of `@zotlit/plugin-services/__fixtures__/plugin-data.ts`. The lint rule `no-save-data` allows `saveData` in that file only.

## Considered options

- **Write a temporary file, then rename it over `data.json`.** Rejected. `adapter.rename` refuses an existing target, so the save must remove `data.json` first, and a cut at that time leaves no `data.json`. Windows can also refuse to rename a file that another program holds open.
- **Write with Node `fs` and `fsync` on desktop.** Rejected. The settings service loads on Obsidian Mobile, which has no Node, and the two platforms would keep two write paths.
- **Keep `loadData` and `saveData` and save again after a failure.** Rejected. `saveData` hides the error, and `loadData` cannot tell a partial file from a file with no settings.
- **Keep the second copy in `localStorage` or `DeviceStorage`.** Rejected. The copy must hold the full text of `data.json`, and a file of the plugin folder works the same on each platform.

## Consequences

- Each save writes two files. The settings save after a pause of 200 ms in the changes, so the cost is small.
- Each device keeps its own `data.json.bak`. Obsidian Sync does not sync it. When the researcher uninstalls ZotLit, Obsidian removes the plugin folder with the copy (`uninstallPlugin`, 124777).
- Obsidian does not call `fsync`, so a power loss can still lose writes that the operating system did not put on the disk. This decision does not prove the order of the two writes on the disk after a power loss.
- `Plugin.saveData` records the time of the save for `onExternalSettingsChange`. ZotLit defines no `onExternalSettingsChange`, so it loses nothing.
- The plugin shell builds the `Notifier` below the settings, so the settings can show the notice.
