---
name: obsidian-settings
description: |
  Write declarative settings tabs for Obsidian plugins using the 1.13.0+ getSettingDefinitions() API.
  Use when creating or editing a PluginSettingTab, adding settings controls (toggle, text, number,
  dropdown, slider, file, folder, color, secret), building settings groups/lists/sub-pages, wiring
  conditional visibility or validation, migrating from the imperative display() approach, or
  touching ZotLit's setting tab, or a feature package's settings page or rows. Also use when opening the
  settings modal from code, deep-linking to a settings sub-page, or revealing/highlighting one
  setting row. Also use when the user mentions "setting tab", "plugin settings",
  "getSettingDefinitions", "SettingControl", "SettingDefinitionItem", "app.setting", or
  "openTabById", even if they don't explicitly ask for this skill.
---

# Obsidian Declarative Settings (1.13.0+)

Settings tabs describe their UI as data — an array of definition objects returned from
`getSettingDefinitions()`. Obsidian handles rendering, search indexing, persistence, and validation.

## Where the API is

- **Types.** From a workspace that depends on `obsidian`, search its installed `node_modules/obsidian/obsidian.d.ts` for
  `SettingControl`, `SettingDefinition`, `PluginSettingTab`, or `SettingPage`. The installed
  declarations match the workspace dependency.
- **Patterns.** [`references/settings-guide.md`](references/settings-guide.md) covers every
  definition shape, control type, validation, visibility, groups, lists, sub-pages, `render`
  callbacks, custom storage, external refreshes, and the settings style guide. Read the section for
  the shape you write before you write it.
- **Migration.** Read [`references/migration-guide.md`](references/migration-guide.md) when you
  convert an imperative `display()` tab.
- **Navigation.** Read
  [`references/navigation-and-popout.md`](references/navigation-and-popout.md) when code opens the
  settings modal, opens a sub-page, reveals one row, or when you check settings on screen (the
  settings window is a separate Electron window by default).

## Traps

- `render` does not auto-save: call `saveData()` yourself. Only `control` saves for you.
- `this.refreshDomState()` re-runs `visible` / `disabled` predicates; `this.update()` rebuilds
  from `getSettingDefinitions()` when definitions are added or removed.
- In a list, an `action` reads the live `index` argument (`action: (el, index) => …`), not the
  index of the outer `map`, which goes stale after a reorder.
- `validate` is a UI gate, not a data invariant: stored values can already be invalid.

### Gotcha: `update()` skips the row holding focus

The reconciler behind `update()`/`refreshCurrentPage` **deliberately skips clearing and re-rendering
any setting row whose `settingEl` contains `document.activeElement`** — it preserves focus while the
user edits a field. A matched row (stable key) only re-runs its `render`/control build when
`e.setting && !e.settingEl.contains(activeElement)`.

**Symptom:** an `action`/button handler inside a row calls `this.update()`; every *other* row
refreshes but the clicked row stays stuck on its pre-action state, because the clicked button is
`activeElement` and lives in that row.

**Fix:** blur the button before triggering the update, e.g. `btn.extraSettingsEl.blur()` (or
`el.blur()`) before the async work. Modal-driven actions are unaffected — focus is on the modal, not
the row.

## ZotLit's setting tab

ZotLit's rows run their Effects through a seam of the platform services. Before you add a setting,
a settings page or a migration, read [the platform services guide](../../../packages/plugin-services/AGENTS.md)
→ Setting tab: it gives where a page lives, how a feature contributes it, and the steps.
