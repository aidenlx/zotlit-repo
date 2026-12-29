# @zotlit/obsidian-kit

## Boundary

A member of the Obsidian API that exists only on desktop is a service tag here, which only a desktop Layer supplies.

DOM handlers, component lifetimes and direct leaf edges stay on the Obsidian object itself; a capability tag holds its readiness, events, reads and calls.

## Bytes of a vault file

`obsidian-vault-file.ts` is the one place that reads them: `openVaultFile` for a file that can change while it is open, such as a PDF, and `vaultFileRanges` for a file that its reader checks by a hash, such as a pack. It picks the way to read: Node on desktop, and on Obsidian Mobile the app's local server, by range when that server gives ranges.

## Menus

`menu-events.ts` raises a menu that ZotLit builds: the menu registers its sections and raises a `zotlit:*-menu` workspace event, so a listener adds entries to the right group. The file that raises a menu holds its event, info type and section order. It calls `raiseMenu` after ZotLit's entries and before the menu shows.

## Test support

- `src/__mocks__/obsidian.ts` is the Vitest stand-in for `obsidian`, and `vitest.setup.js` adds the Obsidian globals. Extend the mock when code touches a new `obsidian` export.
- **Change host types:** read [`src/typings/README.md`](src/typings/README.md) for the source/version, credit and consumer entrypoint.

## Styles

[`DESIGN.md`](DESIGN.md) holds the visual decisions of the plugin UI and [`registry.json`](registry.json) lists the kit. A package stylesheet that needs the theme of `src/theme.css` takes it with `@reference "@zotlit/obsidian-kit/theme.css"`.

Plugin UI merges classes with `cn`, which `utils.ts` re-exports. The Reader build fails when the Reader reaches a class merger, so a module that the Reader loads (the kit's root modules, `@zotlit/plugin-services`) joins classes with `cx` from `class-variance-authority`.

- **Add a component** when a second feature needs the same look. Model it on [`components/obsidian/icon-button.tsx`](src/components/obsidian/icon-button.tsx): one `cva` per part with each variant named by its job, merged at the call site as `cn(look({ variant }), className)`, and each state a `data-*` attribute. Give it a line in `DESIGN.md` → Components.
- **Add a token** to `src/theme.css` as an alias of an Obsidian variable.
- **Audit** the features against `DESIGN.md` with the source-code mode of `npx skills use google-labs-code/stitch-skills --skill 'stitch::extract-design-md'`.

## Host type standards

| Rule                                                                                                                                  | Enforcement                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Keep host augmentations in functional `src/typings/*.d.ts` files; consumers load `index.d.ts`.                                        | `zotlit-private/host-type-owner` in local and CI repo lint; consumer typechecks.            |
| Feature modules may declare only `Workspace.on` overloads for ZotLit-owned `zotlit:*` events; menu events stay with `menu-events.ts`. | `zotlit-private/host-type-owner` in local and CI repo lint.                                 |
| Derive only the used subset from the real host source; record its source, version and upstream credit.                                | Source review using `src/typings/README.md`; signatures are checked by consumer typechecks. |
