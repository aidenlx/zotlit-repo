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

## Editor views and chrome

ZotLit
ephemeral fields are namespaced by view so slice coordinates cannot be mistaken
for native Markdown cursor or scroll coordinates. Native ephemeral state
supports Back/Forward, duplicate tab, and reopening a closed tab within the
session; workspace restart uses persisted state.

The host supplies an Effect runner tied to its owner. Observers distinguish
normal completion, interruption, and failure while preserving the host's
original cause. A join of a host fiber goes through `joinForked`, so an
immediate cancel still stops that work; the lint `zotlit-services/join-forked`
refuses a raw `Fiber.join` of one. The child fiber stays interruptible.
[Workbench host effects](../../packages/template-workbench/src/core/language/host-effects.ts)

Read the active messages at
use time so a language change reaches hover and completion.

Keep visited panels mounted and hide
inactive ones so their editor views survive. Keep current callbacks in a ref so
changing host props does not rebuild the editor. Keep the user's caret
placement across an editor rebuild for a language change.

### Host data and preference boundaries

Keep device and vault
preference scopes separate. Use the editor's mount for overlays so they open
in the correct window.

A caret report records whether the reader focused the pane, so a pane
that merely became visible cannot claim the insertion target.

Use a hidden label for container names in Obsidian because its
`aria-label` also opens a tooltip.

Retain a visited pane only while the same occupant remains at its key.
Keep the occupant map stable across unchanged renders so a vacated
row cannot transfer its editor state to a different entry.

### Obsidian editor styles

Draw Show problem as a focusable link-style control inside the diagnostic
sentence. Override the native unlayered button rules so the control can wrap
with the sentence, including on hover. Restore a focus ring because the
native ring uses the box shadow removed by the inline style.

Style the pinned Fields control from its data state in the
unlayered stylesheet because Obsidian's native icon color takes precedence
over layered utilities.
