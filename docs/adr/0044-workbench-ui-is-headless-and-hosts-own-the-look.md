# Workbench UI serves Obsidian directly with host data ports

The Workbench UI is the Obsidian-layer unit `src/obsidian/workbench-ui/` of
`@zotlit/template-workbench` ([ADR 0100](0100-the-web-template-workbench-is-retired.md)).
It draws with its own `zt:` classes, opens Obsidian's own overlays directly
(`Menu`, `Modal`, `SuggestModal`, tooltips, and notices), and reads the
plugin's Language Pack (`@zotlit/plugin-messages/messages.ts`). The host
adapter (`host.tsx`) carries only data and leaf-specific ports — rendering,
Match data, insertion target, persistence, clipboard, docs/community links,
editor popups, input suggestions, the Fields popover and details, and the Markdown renderer — while the pure-logic suites run in Node.

## Considered options

- **Shared headless component tree (`@zotlit/workbench/ui`) with host theme
  class maps, overlay adapter, host message supply, and React + `preact/compat`
  dual test runs**: originally built to serve both the retired web Template
  Workbench and Obsidian from one markup tree without duplicating components
  (decided on map [#835](https://github.com/aidenlx/zotlit/issues/835)).
  Dropped when [ADR 0100](0100-the-web-template-workbench-is-retired.md)
  retired the web host, because one host needs no theme-map or overlay
  indirection.
- **Three separate Obsidian views with per-view Zustand stores and `Linked
  with tab` context routing**: originally used to associate Profile Editor,
  Note Preview, and Data Explorer across leaves; replaced by side panels and
  one Effect Atom model per Template Workbench View in
  [ADR 0081](0081-fields-and-preview-are-side-panels-of-the-template-workbench-view.md).
- **Portal controls in the shared tree**: rejected because a shared popup
  never looks like an Obsidian menu and never gets Obsidian's keyboard scopes.

## Consequences

- The Workbench UI lives in `packages/template-workbench/src/obsidian/workbench-ui/`
  and draws directly with `zt:` classes and Obsidian primitives; `src/core/`
  stays free of React and Obsidian.
