---
name: obsidian-settings
description: |
  Write declarative settings for Obsidian plugins with the getSettingDefinitions() API.
  Use when creating or editing a PluginSettingTab, adding settings controls (toggle, text, number,
  dropdown, slider, file, folder, color, secret), building settings groups/lists/sub-pages, wiring
  conditional visibility or validation, or touching ZotLit's setting tab, or a feature package's
  settings page or rows. Also use when opening the settings modal from code, deep-linking to a
  settings sub-page, or revealing/highlighting one setting row. Also use when the user mentions
  "setting tab", "plugin settings", "getSettingDefinitions", "SettingControl",
  "SettingDefinitionItem", "app.setting", or "openTabById", even if they don't explicitly ask for
  this skill.
---

# Obsidian settings

## Sources

- **API.** Search `node_modules/obsidian/obsidian.d.ts` of a workspace that depends on `obsidian`
  for `SettingTab`, `PluginSettingTab`, `SettingDefinitionItem`, `SettingControl` and
  `SettingPage`. Its comments say when each callback runs, what it persists and what
  `update()` and `refreshDomState()` refresh.
- **Private API.** [`obsidian-ex.d.ts`](../../../packages/obsidian-kit/src/typings/obsidian-ex.d.ts)
  declares `app.setting` and the `id` of a definition, a group and a page.
- **Runtime behavior.** When the typings and the minimum Obsidian version (`minAppVersion` in
  `manifest.json`) differ, the `app.js` of the minimum version decides. Read it with
  `/obsidian-asar-extract`.
- **ZotLit's setting tab.** ZotLit's rows run their Effects through a seam of the platform
  services. Before you add a setting, a settings page or a migration, read
  [the platform services guide](../../../packages/plugin-services/AGENTS.md) → Setting tab.
- **Open settings from code.** Use
  [`open-settings.ts`](../../../packages/obsidian-kit/src/open-settings.ts): `openSettingsTab`
  opens a tab and a path of page ids, and `revealSetting` scrolls to one row by its id.
- **Check settings on screen.** The settings modal opens in a window of its own by default. Read
  [Verifying on screen](references/navigation-and-popout.md#verifying-on-screen).

## Design a settings page

These rules come from Obsidian's guide for settings.

- Put the general rows first, with no heading. Add group headings only when the page has two or
  more sections. Name a heading by its subject: "Advanced", not "Advanced settings", "General" or
  the plugin name.
- Save each change when the user makes it. Collect an entry of several fields, or a change that
  needs a warning and a confirmation, in a Modal with an explicit confirm button. The tab shows the
  result, for example as a `list` whose `addItem` opens the modal.
- Give each row one control. Put multi-line text in a modal, or at the bottom of the page.
- Keep `desc` to one sentence. Link to the docs for background.
- Use `visible` for a row that has no meaning in the current state. Use `disabled` for a row
  that has meaning but waits for a prerequisite, so the user sees that the option exists.
- Make a sub-page for a long section or a section with its own scope. Keep a section of two or
  three rows on its parent page.
- Give a page declarative `items`. A `SettingPage` subclass (the `page` factory) is outside
  settings search and outside the features that read definitions (`visible`, `disabled`, the
  automatic read and write of a `control`). Use it only for the part that needs imperative DOM.
