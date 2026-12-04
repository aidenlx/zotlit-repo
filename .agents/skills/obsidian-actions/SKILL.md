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

A command is a `registration` of its feature: a layer that provides nothing and adds the command through the shell's plugin host. `rg 'addCommand\('` finds the registrations to copy.

- Give the command a bare `id`: Obsidian prefixes the plugin id. Its `name` is a message in Obsidian's wording (`/inlang-i18n`).
- A command for one kind of file uses `checkCallback` (or `editorCheckCallback`): `checking` answers visibility, the second call runs it.
- A command and a menu entry for the same operation share one handler function; each surface resolves its own target and calls it.

## The section rule

Obsidian's `Menu.sort()` shows a menu's entries grouped by section, in the order the menu registered its sections with `addSections`, a separator between groups. A section the menu never registered sorts **after every registered one — below "Delete"**. So every entry names a section its menu registered:

| Menu | Registered sections (Obsidian 1.14.4) |
|---|---|
| File explorer file menu | `title` `open` `action-primary` `action` `info` `info.copy` `view` `system` `""` `danger` |
| A view's More options | `close` `pane` `open` `action` `find` `info` `info.copy`¹ `view` `view.linked`¹ `system` `""` `danger` |
| Tab header | `title` `close` `pane` `open` `action` `find` `info` `info.copy`¹ `view` `view.linked`¹ `system` `""` `danger` |

¹ A submenu ("Copy path", "Open linked view"); an entry there lands inside it.

In those host menus, take the section from ZotLit's shared section list, by what goes in each: `pane` checked display choices, `open` opening the file elsewhere, `action` doing something with it, `info` reading out or copying what identifies it, `view` opening a view about it, `danger` replacing or deleting what the user wrote. The lint rule `zotlit-menu/no-literal-section` holds every `setSection` argument to such a list, and its message names the lists.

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

ZotLit has one `file-menu` listener; a feature adds a **segment** to it, and the host's list orders the segments. [The platform services guide](../../../packages/plugin-services/AGENTS.md) → File menu names the listener, the context it resolves and its test fixture.

- Obsidian's `source` tells the menus apart: `file-explorer-context-menu`, `more-options`, `tab-header`, `link-context-menu`, …; `leaf` is set on a view's own menus.
- A file view's More options raises `file-menu` with `source: "more-options"` and its leaf, so an entry for one view reads `leaf.view`.
- A multi-file selection raises Obsidian's separate `files-menu` event.

## A view's own More options

`onPaneMenu(menu, source)` calls `super.onPaneMenu` first, then adds entries in the shared sections: display toggles and checked modes in `pane` (beside Obsidian's "Reading view"), opening other documents in `open`, choosing and refreshing in `action`, copying keys in `info`, restoring defaults in `danger`. `rg 'onPaneMenu\('` finds the views to copy.

## Menus ZotLit builds itself

A menu ZotLit creates with `new Menu()` around a research object — an annotation card, a colour, a comment editor, a picker of Attachments or cited works — is a **raised menu**: it registers sections and raises a `zotlit:*-menu` workspace event, the way Obsidian raises `file-menu`, so a listener adds entries to the right group. Group its entries with sections rather than `addSeparator()`. [The Obsidian kit guide](../../../packages/obsidian-kit/AGENTS.md) → Menus gives the steps to raise one.

## Testing

- The `obsidian` mock records each item's `section` and the menu's `sections`: assert sections, not positions.
- Drive a file menu segment through the real listener with the fixture that the platform services guide → File menu names.
- In the running app (`/obsidian-debug`), open the menu and read `body > .menu`: each `.menu-group` is a section group. Obsidian's CSS hides a separator that follows another.
