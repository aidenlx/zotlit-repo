---
name: obsidian-actions
description: |
  Commands and menus in the Obsidian plugin: registering a command, adding an entry to
  Obsidian's file menu or a view's "More options" menu, building a menu of ZotLit's own, and
  the `zotlit:*-menu` events other plugins render into. Use when adding or changing a command
  or menu entry, choosing a menu section or icon, or exposing a menu to listeners.
---

# Commands and menus

Every feature package owns its commands and menu entries, and contributes them through its feature value ([the plugin shell guide](../../../packages/plugin-shell/AGENTS.md) → A feature).

## Commands

`rg 'addCommand\('` finds the registrations to copy.

- Give the command a bare `id` (`addCommand` in `obsidian.d.ts` says why). Its `name` is a message in Obsidian's wording (`/inlang-i18n`).
- A command for one kind of file uses `checkCallback` (or `editorCheckCallback`).
- A command and a menu entry for the same operation share one handler function; each surface resolves its own target and calls it.

## The section rule

Obsidian's `Menu.sort()` groups a menu's entries by section, in the order the menu registered its sections with `addSections`, a separator between groups. Every entry names a section its menu registered:

| Menu | Registered sections (Obsidian 1.15.1) |
|---|---|
| File explorer file menu | `title` `open` `action-primary` `action` `info` `info.copy` `view` `system` `""` `danger` |
| A view's More options | `close` `pane` `open` `action` `find` `info` `info.copy`¹ `view` `view.linked`¹ `system` `""` `danger` |
| Tab header | `title` `close` `pane` `open` `action` `find` `info` `info.copy`¹ `view` `view.linked`¹ `system` `""` `danger` |

¹ A submenu ("Copy path", "Open linked view"); an entry there lands inside it.

In those host menus, choose the section by what goes in it: `pane` checked display choices, `open` opening the file elsewhere, `action` doing something with it, `info` reading out or copying what identifies it, `view` opening a view about it, `danger` replacing or deleting what the user wrote.

Every entry of a host menu, and of a menu of verbs, carries an icon:

```ts
menu.addItem((item) =>
  item
    .setSection(dangerSection) // from the shared section list
    .setTitle(m.example_overwrite_name())
    .setWarning(true) // every danger entry
    .setIcon("file-x")
    .onClick(() => void overwrite()),
);
```

- A menu whose rows are a list of names — examples, Profiles, languages — calls `setNoIcon()` so the rows read flush; check marks stay. A `setIsLabel(true)` row carries no icon.
- Menu construction is synchronous; only `onClick` may await. Read anything a click needs after an `await` (a trigger's box) before the first `await`.
- A menu opened from a control anchors under it, as [UI seams](../../../apps/obsidian/policies/ui-seams.md) → View state and menus says.

## File menu entries

A feature adds a **segment** to ZotLit's one `file-menu` listener: [the platform services guide](../../../packages/plugin-services/AGENTS.md) → File menu.

- Obsidian's `source` tells the menus apart: `file-explorer-context-menu`, `more-options`, `tab-header`, `link-context-menu`, …; `leaf` is set on a view's own menus.
- A file view's More options raises `file-menu` with `source: "more-options"` and its leaf, so an entry for one view reads `leaf.view`.
- A multi-file selection raises Obsidian's separate `files-menu` event.

## A view's own More options

`onPaneMenu(menu, source)` calls `super.onPaneMenu` first, then adds entries in the sections above. `rg 'onPaneMenu\('` finds the views to copy.

## Menus ZotLit builds itself

A menu ZotLit creates with `new Menu()` around a research object — an annotation card, a colour, a comment editor, a picker of Attachments or cited works — is a **raised menu**, the way Obsidian raises `file-menu`: [the Obsidian kit guide](../../../packages/obsidian-kit/AGENTS.md) → Menus gives the steps. Group its entries with sections rather than `addSeparator()`.

## Testing

- Assert sections in the `obsidian` mock, not positions.
- In the running app (`/obsidian-debug`), open the menu and read `body > .menu`: each `.menu-group` is a section group. Obsidian's CSS hides a separator that follows another.
