# @zotlit/obsidian-kit

## Boundary

A member of the Obsidian API that exists only on desktop is a service tag here, which only a desktop Layer supplies: `VaultDisk` (`obsidian-vault-disk.ts`) holds the vault's folder on disk, the full path of a vault file and the reconcile of a file written to disk, and the plugin shell's `desktopPlatform` supplies it. Obsidian-zone code reads `VaultDiskOption`, the disk as an `Option` that a Node-free host gives as `None`, so each reader handles a vault with no folder on disk.

## Menus

`menu-events.ts` raises a menu that ZotLit builds: the menu registers its sections and raises a `zotlit:*-menu` workspace event, so a listener adds entries to the right group. The file that raises a menu holds its event, info type and section order:

1. Add the event to `ZotLitMenuEvents` by declaration merging (`declare module "@zotlit/obsidian-kit/menu-events.ts"`) and name its sections with `const fooMenu = menuEvent("zotlit:…", [...])`; the typing of a listener's `workspace.on` follows.
2. Take ZotLit's own entries' sections from `const SECTION = menuSections(fooMenu)`.
3. After ZotLit's entries and before the menu shows, call `raiseMenu(menu, { workspace: app.workspace, event: fooMenu, info })`.

## Test support

- `src/typings/` declares Obsidian's private APIs that the plugin reads (`obsidian-ex.d.ts`, `codemirror-ex.d.ts`); a consumer's tsconfig includes these files.

## Styles

[`DESIGN.md`](DESIGN.md) holds the visual decisions of the plugin UI and [`registry.json`](registry.json) lists the kit. `src/theme.css` owns the Tailwind theme: the layer order, the `zt` prefix, the `@theme` tokens, the utilities and the `.zt-root` preflight.

A file that the Reader plugin loads (the kit's root modules, `@zotlit/plugin-services`) joins classes with `cx` from `class-variance-authority`, which adds no merger to that bundle; other plugin UI merges with `cn`, which `utils.ts` re-exports.

- **Add a component** when a second feature needs the same look. Model it on [`components/obsidian/icon-button.tsx`](src/components/obsidian/icon-button.tsx): one `cva` per part with each variant named by its job, merged at the call site as `cn(look({ variant }), className)`, and each state a `data-*` attribute. Give it a line in `DESIGN.md` → Components.
- **Add a token** to `src/theme.css` as an alias of an Obsidian variable.
