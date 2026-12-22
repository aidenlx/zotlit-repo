---
name: obsidian-settings
description: Declarative settings of an Obsidian plugin with getSettingDefinitions(). Use when adding or changing a setting, a settings page or its validation and visibility, or when code opens the settings modal, a sub-page or one row.
---

# Obsidian settings

## Sources

- **API.** Search `node_modules/obsidian/obsidian.d.ts` of a workspace that depends on `obsidian`
  for `SettingTab`, `PluginSettingTab`, `SettingDefinitionItem`, `SettingControl` and
  `SettingPage`. Its comments say when each callback runs, what it persists and what
  `update()` and `refreshDomState()` refresh.
- **Private API.** [`typings/index.d.ts`](../../../packages/obsidian-kit/src/typings/index.d.ts)
  loads the declarations of `app.setting` and the `id` of a definition, a group and a page.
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
  more sections.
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
