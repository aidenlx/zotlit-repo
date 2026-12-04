# Workbench UI serves Obsidian directly with host data ports

The Workbench UI is the Obsidian-layer unit `src/obsidian/workbench-ui/` of
`@zotlit/template-workbench` ([ADR 0100](0100-the-web-template-workbench-is-retired.md)).
It draws with its own `zt:` classes, opens Obsidian's own overlays directly
(`Menu`, `Modal`, `SuggestModal`, tooltips, and notices), and reads the
plugin's Language Pack (`@zotlit/plugin-messages/messages.ts`). The host
adapter (`host.tsx`) carries only data and leaf-specific ports — rendering,
Match data, insertion target, persistence, clipboard, docs/community links,
editor popups, input suggestions, the Fields popover and details, and the Markdown renderer — while the pure-logic suites run in Node.

View state and panel ownership live in one Effect Atom model per Template
Workbench View, with Fields and Preview as side panels of the same view and
Template Data Explorer as a standalone view ([ADR 0081](0081-fields-and-preview-are-side-panels-of-the-template-workbench-view.md)).
Annotation keeps its separate tab and inline Edit format action
([ADR 0041](0041-annotation-format-has-its-own-workbench-tab.md)). Match
follows [ADR 0039](0039-a-profile-match-lives-in-the-profile-document.md):
visible and disabled for Default, enabled for named profiles; a restored
Default state that names Match opens the first enabled tab. Name and
Properties show their configured values before an Item is selected, with
separate no-item, loading, missing-value, and failed-result states. Folder
controls show the effective value and its settings source. Template source
uses monospace; labels and rendered notes use Obsidian's typography.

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
- Pure-logic suites cover the model, Render Scheduler, problems, panel rules,
  and choosers in Node; End-to-end Runs verify the rendered Obsidian UI.

## Editor views and chrome

The Template Workbench View and the Template Data Explorer each persist and
restore view state through their model. Changes to persisted fields request a layout
save. Ephemeral restoration waits for the matching source and mounted pane,
clamps old selections, and preserves focus unless focus was requested. ZotLit
ephemeral fields are namespaced by view so slice coordinates cannot be mistaken
for native Markdown cursor or scroll coordinates. Native ephemeral state
supports Back/Forward, duplicate tab, and reopening a closed tab within the
session; workspace restart uses persisted state.

The Match tree and Properties list share their drag affordance. Draw the drop
marker with an absolutely positioned pseudo-element so it can sit in the gap
without shifting rows. The list passes its gap and border sizes as CSS
properties if they differ from the defaults.

The host supplies an Effect runner tied to its owner. Observers distinguish
normal completion, interruption, and failure while preserving the host's
original cause. When joining a host fiber, install the interrupt
finalizer before the caller can be interrupted so an immediate cancel
still stops that work. The child fiber stays interruptible.
[Workbench host effects](../../packages/template-workbench/src/core/language/host-effects.ts)

Own one model per editor. Use the host's registry when given, or dispose
the editor's own registry with the editor. A tree without an editor
reads an inert model created on demand. Read the active messages at
use time so a language change reaches hover and completion.

The host can add editor extensions, completion row cells, and searchable
selects. With no override, use CodeMirror's list and a native select. Keep
short fixed lists native. Search keywords remain separate from the displayed
labels. Side panel sizes use custom properties in the host's namespace.

Tabs use arrows, Home, and End. Keep visited panels mounted and hide
inactive ones so their editor views survive. Hidden slices report no
selection and accept no reveal. On becoming visible, a slice reports
its selection in master offsets. Keep current callbacks in a ref so
changing host props does not rebuild the editor. Keep the user's caret
placement across an editor rebuild for a language change. A scalar
pane shows only its value and refuses a line break. The whole-file
Advanced pane alone uses the line gutter.

Use stable portal hosts for Annotation and Shared Partial call boxes.
A selection touching a call reveals its source. Child controls can
act without revealing it. The Note preview's selected line lives in
master offsets so an edit in either pane can move it. Let the host own
scrolling so browser scroll anchoring holds the pane when a box changes
height. Put the focus ring outside the scroll container.
[Editor provider](../../packages/template-workbench/src/obsidian/workbench-ui/editor.tsx) · [Editor boxes](../../packages/template-workbench/src/obsidian/workbench-ui/editor-boxes.ts) · [Slice editor](../../packages/template-workbench/src/obsidian/workbench-ui/slice-editor.tsx)

### Host data and preference boundaries

Route data ports, clipboard, guide links, and preference scopes through the
host adapter. Anchor a context menu at the pointer, and an action menu below
its control. Interrupting a chooser or confirmation closes it. Omit
host-dependent actions if the host cannot supply them. Keep device and vault
preference scopes separate. Use the editor's mount for overlays so they open
in the correct window.

Return focus to the Fields action when the popup closes unless
insertion has already moved focus into the editor. Let Escape close
field details or clear the search before it closes the popup. In a wide
view the details appear beside their row and count as inside the Fields
popup. Hosts without that overlay use the details bar at every width.
A caret report records whether the reader focused the pane, so a pane
that merely became visible cannot claim the insertion target.

Tooltips supply presentation attributes without event handlers.
Use a hidden label for container names in Obsidian because its
`aria-label` also opens a tooltip.
[Host adapter](../../packages/template-workbench/src/obsidian/workbench-ui/host.tsx)

Retain a visited pane only while the same occupant remains at its key.
Keep the occupant map stable across unchanged renders so a vacated
row cannot transfer its editor state to a different entry. Return
the original view state for an update with no changed property.
The host assembles Help links from shared guide paths and its own
docs and community locations.
[Visited panes](../../packages/template-workbench/src/obsidian/workbench-ui/visited.ts) · [Help paths](../../packages/template-workbench/src/obsidian/workbench-ui/help-pages.ts)

### Obsidian editor styles

Draw Show problem as a focusable link-style control inside the diagnostic
sentence. Override the native unlayered button rules so the control can wrap
with the sentence, including on hover. Restore a focus ring because the
native ring uses the box shadow removed by the inline style. Render plain
text when the preview has no editor to open.

Use native pills for Match chips. Remove the property input's width allowance
and preserve whole words until a word needs to wrap. Keep the compact pill
remove mark. Style the pinned Fields control from its data state in the
unlayered stylesheet because Obsidian's native icon color takes precedence
over layered utilities.

[Workbench styles](../../packages/template-workbench/src/obsidian/workbench-ui/workbench.css)
