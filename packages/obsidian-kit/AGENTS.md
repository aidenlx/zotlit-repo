# @zotlit/obsidian-kit

The Obsidian layer of the plugin's base: code over the `obsidian` API and nothing of Node or Electron, so it loads on Obsidian Mobile. It holds the capability tags (`obsidian-*.ts`), the CLI helpers, the shared Preact components (`components/`, with the wrappers of Obsidian's controls in `components/obsidian/`), view atoms and view runners, notices and toasts, menus and popovers.

## Boundary

The package is the Obsidian zone (`zotlit.layer` in `package.json`, [ADR 0117](../../docs/adr/0117-runtime-zones-are-checked-by-the-module-graph.md)). The runtime check (`pnpm run lint:runtime-zones`) fails on reach to Electron or to a desktop-zone file such as `@zotlit/obsidian-desktop`, and lint refuses Node built-in imports and the Node globals. The `src/worker/` folder is the Worker zone: the CLI diagnostics factory (`worker/cli-diagnostic.ts`), which the Item Query job reads in the ZoteroReads Worker. Desktop-only code goes to `@zotlit/obsidian-desktop`. A member of the Obsidian API that exists only on desktop is a service tag here, which only a desktop Layer supplies: `VaultDisk` (`obsidian-vault-disk.ts`) holds the vault's folder on disk, the full path of a vault file and the reconcile of a file written to disk, and the plugin shell's `desktopPlatform` supplies it. Obsidian-zone code reads `VaultDiskOption`, the disk as an `Option` that a Node-free host gives as `None`, so each reader handles a vault with no folder on disk. Lint refuses a `FileSystemAdapter` import everywhere except the `src/desktop/` layers of the packages on the plugin-code lint rules (their `__fixtures__` included), `@zotlit/obsidian-desktop`, `packages/e2e` and test files; a `__fixtures__` file outside `src/desktop/` is refused. The package imports `@zotlit/plugin-kernel` and no service or view of the app. `ViewServiceRegistry` (`view-atoms.ts`) is open: a host lists its view services by declaration merging.

## Menus

`menu.ts` anchors a menu under the control that opens it (`showMenuAtButton`). `menu-events.ts` raises a menu that ZotLit builds: the menu registers its sections and raises a `zotlit:*-menu` workspace event, so a listener adds entries to the right group. The file that raises a menu holds its event, info type and section order:

1. Add the event to `ZotLitMenuEvents` by declaration merging (`declare module "@zotlit/obsidian-kit/menu-events.ts"`) and name its sections with `const fooMenu = menuEvent("zotlit:…", [...])`; the typing of a listener's `workspace.on` follows.
2. Take ZotLit's own entries' sections from `const SECTION = menuSections(fooMenu)`.
3. After ZotLit's entries and before the menu shows, call `raiseMenu(menu, { workspace: app.workspace, event: fooMenu, info })`.

## Test support

- `src/__mocks__/obsidian.ts` is the Vitest stand-in for `obsidian` (its `Menu` keeps insertion order and records each item's `section` and the menu's `sections`), and `vitest.setup.js` adds the Obsidian globals. A consumer's Vitest config takes both from `@zotlit/obsidian-kit/vitest` (`obsidianMock`, `obsidianSetupFile`). Extend the mock when code touches a new `obsidian` export.
- `src/__fixtures__/` holds the in-memory capability sources (`obsidian-<tag>.ts`), the keymap, notifier and view fixtures.
- `src/typings/` declares Obsidian's private APIs that the plugin reads (`obsidian-ex.d.ts`, `codemirror-ex.d.ts`); a consumer's tsconfig includes these files.

## Styles

[`DESIGN.md`](DESIGN.md) holds the visual decisions of the plugin UI and [`registry.json`](registry.json) lists the kit. `src/theme.css` owns the Tailwind theme: the layer order, the `zt` prefix, the `@theme` tokens, the utilities and the `.zt-root` preflight. A host's stylesheet imports it and names each package's `src/` in an `@source` line, so Tailwind sees its classes; a package stylesheet that needs the theme takes it with `@reference "@zotlit/obsidian-kit/theme.css"`.

A file that the Reader plugin loads (the kit's root modules, `@zotlit/plugin-services`) joins classes with `cx` from `class-variance-authority`, which adds no merger to that bundle; other plugin UI merges with `cn`, which `utils.ts` re-exports.

- **Draw with the kit.** A feature takes its controls from the registry. `pnpm lint:files <paths>` names the token or the kit variant for each class it refuses.
- **Add a component** when a second feature needs the same look. Model it on [`components/obsidian/icon-button.tsx`](src/components/obsidian/icon-button.tsx): one `cva` per part with each variant named by its job, merged at the call site as `cn(look({ variant }), className)`, and each state a `data-*` attribute. Give it an item in `registry.json` and a line in `DESIGN.md` → Components; `pnpm lint:design` checks both files.
- **Add a token** to `src/theme.css` as an alias of an Obsidian variable. `pnpm lint:styles` fails until `cn` in `@zotlit/plugin-kernel/tw.ts` knows it, and until each new stylesheet has an importer.
- **Compare** the plugin UI before and after a change to classes or kit components with `pnpm ui-diff <base-ref-or-worktree>`; `--help` lists the scenes and exit codes.
- **Audit** the features against `DESIGN.md` with the source-code mode of `npx skills use google-labs-code/stitch-skills --skill 'stitch::extract-design-md'`.
