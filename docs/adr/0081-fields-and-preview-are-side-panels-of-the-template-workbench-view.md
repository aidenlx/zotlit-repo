# Fields and Preview are side panels of the Template Workbench View

## Context

Three separate Obsidian leaves (the Template Workbench View, Note Preview, and Template Data Explorer) associated through native leaf groups ("Linked with tab") relied on two rules to decide which editor a companion described:

- The source binding followed the editor in the group, while Note Preview also read its document through `quick-preview` and vault events by file path.
- Item and Annotation selection traveled on a workspace event, accepted only within the same group.

When a group lost its editor — for example when the editor's leaf moved to another file and the Profile opened again in a new tab — the two rules disagreed. Note Preview kept showing the document and live edits so it looked connected, while item choices stopped traveling between it, Fields, and the editor; layout code then saw "unrelated" companions, moved the editor to a pop-out, and opened duplicates.

Note Preview is never used without its editor, and Template Data Explorer is rarely used with one. The editor already owns a render scheduler and a preview session for its Properties and Name tabs, so a separate Note Preview leaf duplicated both for the same document and Item.

## Decision

- **One view, one selection, one Item row.** The Template Workbench View shows Preview as a side (or lower) panel and Fields in an inset popover or docked leading column. One shared Item row above the panels (`ItemRow` in `@zotlit/template-workbench/obsidian/workbench-ui/item-row.tsx`, carrying the "Choose item" button rather than a header action) names the Item every panel reads once. Each panel reads the editor's own selection, render scheduler, and preview session; no selection event, leaf group, or editor lookup connects them.
- **Every open lands in the Workbench window.** One function, `openTemplateWorkbench` (`packages/template-workbench/src/desktop/view/open.ts`), opens a Template Document in the Workbench for every route: commands, file menus, the Markdown header action, settings rows, the recovery notice, and Customize (which opens the View directly). It reveals the window that already holds the document; an open starting from a leaf in a Workbench window (Open as Markdown and back, Edit partial, Extract to partial, Customize citation text from the pane menu) opens in that window; a Workbench leaf restored in the main window moves into a Workbench window; otherwise the open makes a new window. Every open shows the Preview, while the Fields popover waits for the reader.
- **One command.** "Open template workbench" (`open-template-workbench`) opens the active Profile, Citation Template, Shared Partial, or the Profile of the active Literature Note with its Item and the note to update. The file menu and Markdown header action carry the same entry; the pane menu's citation entry uses "Customize citation text".
- **Derived placement from measured view size (specs [#1952](https://github.com/aidenlx/zotlit/issues/1952), [#1962](https://github.com/aidenlx/zotlit/issues/1962); tickets [#1953](https://github.com/aidenlx/zotlit/issues/1953), [#1954](https://github.com/aidenlx/zotlit/issues/1954), and feedback on [#1960](https://github.com/aidenlx/zotlit/issues/1960)).** Panel state (Preview shown flag, width, and lower-height share; Fields `pinned`, `hidden`, and `width`) lives in the Workbench model and is saved with the view's state, while placement is derived from panel state and the measured box below the shared Item row. Resizing changes only placement, never what the reader chose to show.
  - **Preview placement.** Preview is a column when the view is 896 px (56 rem at 16 px root font size) wide or wider, and goes under the editor in narrower views. Its column claims side space first (default width 400 px) and grows until the editor keeps 360 px. Below the editor, the editor keeps at least 320 px of height (its toolbar, tab rows, task line, and five source lines, scrolling when content needs more).
  - **Menu sizing and repair commands.** Every drawn resize handle can be sized without a drag (WCAG 2.5.7, [#1956](https://github.com/aidenlx/zotlit/issues/1956)): the pane menu lists a size group per drawn handle; menu entries, keys, and drags step from the drawn size, widest width keeps every column in place past the handles, and menu changes announce the new size. Problem-to-repair commands are one shared set (`repairCommands`, [#1957](https://github.com/aidenlx/zotlit/issues/1957)) that close the Fields popover without changing other panels; Show problem reveals the call and announces why it fails.
  - **Help action.** Help is a view action listing the docs pages from `HELP_PAGES` and the community page from `communityUrl`; the pane menu holds no Help.
- **The Template Data Explorer stays a standalone view** for the `explore` Companion action and its command. It keeps its own Item and Annotation choice. It follows, publishes to, and inserts into no editor. Its fields are copy-only.
- **The Note Preview view type, selection event, and companion lookup are removed.** `zotlit:workbench-selection`, `activeTemplateWorkbench`, `subscribeActiveTemplateWorkbench`, and companion layout opens are gone, with no migration for saved Note Preview leaves. A saved Explorer leaf restores as a standalone Explorer, and its group membership has no effect.

### One Fields Panel, in the Fields popover or docked

One Fields Panel (`FieldsPanel` in `packages/template-workbench/src/obsidian/workbench-ui/fields-panel.tsx`) provides the same content and action at every width, in two presentations (spec [#1962](https://github.com/aidenlx/zotlit/issues/1962), tickets [#1963](https://github.com/aidenlx/zotlit/issues/1963)–[#1969](https://github.com/aidenlx/zotlit/issues/1969)):

- **Fields popover and docked panel.** The Fields action ("Fields", lucide `braces`, also "Show fields" in the pane menu) opens the Fields Panel. Unpinned, it stands in a non-modal `PinnedPopover` inset at the right edge of the view (as tall as the view minus `--size-4-2` on top, right, and bottom), following resizes with no scrim, no inert background, and no Tab trap so editor and Preview stay usable. Opening focuses field search; a second press, outside press, close button, or Escape closes it (returning focus to the action except on outside press). Insert closes it and leaves focus in the editor after the inserted field; Shift on Insert keeps it open with focus on that row's Insert button. Repair commands close it and move focus to the revealed target.
- **Pinning and docking.** Pinning from the panel header docks the panel as a non-modal leading column before the editor (width 240–480 px, resizable by drag, keys, and the "Resize fields" size menu) while room leaves the editor 360 px beside a 240 px panel and handle (`canPin`). When docked, the Fields action hides or shows it while keeping the pin (`hidden`); where the view lacks room, the pin is disabled with "Widen the view to pin" and a pinned panel notes "Pinned · opens over the editor in narrow views". Pinning focuses the docked search; unpinning opens the popover; a restored or widened dock takes no focus; hiding or collapsing a focused dock returns focus to the Fields action.
- **State and placement.** Popover visibility is transient model state `fieldsPanel: "open" | "closed" | "to-editor"` (never saved; `to-editor` closes and leaves focus in the editor). Saved panel state holds Preview state plus Fields `pinned`, `hidden`, and `width` (an older saved unpinned Fields column restores closed). Placement is `FieldsPlacement = "docked" | "popover" | "closed"` with `canPin`: Preview claims the side first; a popover open when widening docks the panel closes into the dock so narrowing again opens no popover by itself, and no view size opens the popover automatically.
- **Rows and details.** Each row shows a field's label and the sample Item's value on one line (truncating with "…"). Click or Enter on the ↑/↓-selected row toggles details while focus stays in search; hover opens nothing and moves no layout. The row's Insert button (`text-cursor-input`, shown on hover, focus, or selection) or Mod+Enter inserts the field. Details show the full value, template path, and "In your note" with snippet and result (`snippetResult` beside `renderSnippet`), plus Insert and Copy (closing details and announcing "Inserted …" or "Copied …"). At ≥600 px view width, details open as a nested `PinnedPopover` beside the row; in narrower views, they sit in a fixed-height footer bar (reading view size from the model rather than a container query because Obsidian popovers mount on `document.body`). Both popovers bind Mod+Enter via `PinnedPopover`'s `pageKeys` so Obsidian's global hotkeys do not intercept it. A press outside the details and their row closes them. Escape closes details, then clears search, then closes the popover (stopping after search when docked).
- **Sections and lists.** Each section header shows its icon, label, top-level field count, and chevron, sticks while scrolling, and toggles collapse on click; "Collapse all sections" and "Expand all sections" sit in the panel header before the pin; search opens every matching section. A label starts at the section icon's left edge; a nested field's label stands a little in, behind a thin guide line. The standalone Template Data Explorer shares the section header while keeping its own row layout. The Fields Panel displays list fields by shape (`lists: "shape"`): item count and items on one line, opening lists of records to one row per property (no index rows; standalone Explorer keeps index rows for annotation exploration). A list of plain values does not open. In the Fields Panel, the Annotations row's menu explores the view's chosen annotation. List snippets never name an index, offering "In one line" (`join` / `map`+`join` when items read as text) and "Each item" (Markdown `- ` list lines), driven by `explorer/list-items.ts`. "Each item" is always offered, and the row's Insert uses the first form offered.
- **Preview header row.** The Preview Panel's header row (heading, caption, "File name: …" via `PreviewFilenameLabel`) is sticky at the top of its scroll area, beside and under the editor, with scroll padding so focused controls stay clear of it.

### The Workbench is Effect-native, with no zustand

The Workbench's view state runs on Effect Atom (`effect/reactivity`), following [apps/obsidian ADR 0082](../../apps/obsidian/docs/adr/0082-obsidian-views-read-effect-services-through-view-atoms.md), so each fact has one owner and no surface can hold a stale copy:

- **`packages/template-workbench/src/obsidian/workbench-ui/` owns a workbench model of atoms** in place of a zustand store: the Item, Annotation, Citation example and Variant, Partial caller and Profile, tab, root, Advanced, preview settings, panel state, and editor presentation. Pure transitions `(state) => state` change it. The UI reads it through the registry provider and a model context (`@effect/atom-react`).
- **The render scheduler is Effect code over that model.** Its input (source, Item Snapshot, selection, settings) is a derived atom, not a value that a host pushes. Its quiet time is a `sleep` that a newer input interrupts. Its state (result, retained, busy, stale reason) is an atom. The host supplies only the render Effect.
- **The rest of the Workbench UI is Effect-native too.** The document controller publishes its source, slices, and Problems as atoms in place of `subscribe` listeners for state. `subscribe` stays as the transaction stream for the readers that need every CodeMirror transaction (partial boxes, the note pane, the slice ViewPlugin, and the Obsidian insert target), because an atom keeps only its last value. The host interface (`WorkbenchHost`) gives Effects and services, and no runner: the UI forks its work on the registry's runtime, so an unmount interrupts it. React components read atoms and call commands, holding no `useState` copy of model state, no `useEffect` subscription, and no forked-Effect hook.
- **Obsidian mounts the model in its view registry**, seeded with `ViewServices`, and adds a per-leaf host model for saved state and title.
- **One read per chosen Item.** A derived atom reads the chosen Item's data through `TemplateDataReads`. The tabs, the Fields panel, and the Preview panel all derive from it. A new choice interrupts the read it replaces, eliminating generation counters, late-result guards, and separate snapshot loads.
- **Gestures are per-leaf commands**: choose an Item, choose an Annotation, Run, refresh, insert a field, and export Template Data. The leaf's close interrupts them.

## Considered options

- **Keep three leaves; bind a group without an editor to the active editor.** Keeps two association rules and the event bus; the same class of bug returns with the next unplanned layout state.
- **Re-link companions when an editor opens on their document.** Changes the reader's link groups without asking and fails for an editor unlinked on purpose.
- **Show an empty "link an editor" state.** Consistent, but gives the reader a visible disconnect rather than sync.
- **Separate Fields column at wide widths and a flat Fields Picker popover at narrow widths** (tried in [#1955](https://github.com/aidenlx/zotlit/issues/1955)): gave the reader two different tools for one task and switched tools when resizing the view. Replaced in [#1962](https://github.com/aidenlx/zotlit/issues/1962) by one Fields Panel in either a popover or a pinned dock.

## Consequences

- One render per document and Item, not two. The Preview panel cannot show an Item other than the one the editor's tabs show.
- The Preview's settings from [ADR 0048](0048-the-note-preview-keeps-its-settings-in-native-chrome.md) live in the editor's pane menu while the Preview panel shows. Show Markdown and the updated-section choice are pane-menu entries only, not view actions.
- Moving, pinning, and closing a panel as an Obsidian leaf are no longer available. Hide, pin, and resize are the controls; "Open template workbench" keeps its dedicated window so Preview has room.
- Problems found by the Preview reach the editor's Problems area directly, removing cross-view problem hand-off.
- Field insertion exists only in the Fields panel, where the target editor is known.
- A saved workspace that holds a Note Preview leaf shows it as a tab of an unknown view type, which the reader closes.

## Scheduler publication and surface state

Observe the scheduler to run its quiet timer and render Effect. A new
source, selection, external invalidation, or host hold advances the
generation and interrupts obsolete work. Run ends the timer and starts
an explicit job. Stop and On demand leave a render already in flight
eligible to land. Turning Live on starts a new quiet period. Removing
the Item clears output for the previous one. The scheduler compares
selection objects by reference, so a changed choice has a new object.

Take render results from the render atom's own value so an immediate
render does not write another atom during its build. Consume each
render result or reported host failure once. An interrupted or stale
attempt publishes no result and captures no report. Each published
attempt has its own sequence even when the source is identical. Capture
the report from that result with its trigger and full selection so a
later edit cannot change the evidence. Preserve the host's original
error when constructing a failure result.

Keep successful output per surface and require the same Template
Document and selection before reusing it. A Properties failure makes
the note surface unsuccessful even when the renderer returned a partial
body. Independent output can still land. Rebase retained Properties
positions to the current draft. Drop the value of a removed row but
keep its diagnostic without a row number. Memoize the result for the
same attempt and draft so an unchanged read keeps its identity.

The Preview, Properties example, and Name example share the pending
state mapping. A pending live check shows rendering when there is no
output yet. On demand can leave a result waiting for Run. A host hold
blocks a new render and can leave previous output visible. An invalid
draft uses the failure state, with retained output only when that
surface produced it. An empty surface has no previous preview to
describe.
[Render scheduler](../../packages/template-workbench/src/obsidian/workbench-ui/scheduler-atoms.ts) · [Pending view](../../packages/template-workbench/src/obsidian/workbench-ui/pending-view.ts)

### Per-editor view state

Keep the controller authoritative for text and let one model hold the
current controller, preview choices, and panel state. Hosts can supply
derived view and Item data and share one runtime across editors. Read
choices independently so changing one selection updates only its
consumers. A chosen Citation example carries its own data. An explicit
Item choice for the Citation root replaces that example. Without an
Item, a Sample Annotation can supply its own parent.

Persist panel choice and size. Derive placement from the measured
container. Keep popover visibility, announced size, focus requests, and
live-region counts in memory. Pin and unpin can move Fields between a
popover and a dock. Moving a focused popover into a dock closes that
popover, so a later resize cannot reopen it. Only reader actions open
the undocked popup. Keep the Fields live region across popup closure
and count repeated announcements.

Scope clipboard, chooser, and partial creation commands to their
surfaces. A failed choice acts as dismissal, and failed creation leaves
the text alone. Retry Match reads through their revision and retry
signals. Treat a failed Match evaluation as failed even if its cause
was a defect.
[Workbench model](../../packages/template-workbench/src/obsidian/workbench-ui/model.ts)

### Placement and sizing

Lay out docked Fields, editor, and Preview in that document order.
Move Preview from a column to below the editor when the container is
narrower than 56 rem at the hosts' 16 px root size. Keep Preview at the
same point in the tree so it stays mounted across the breakpoint.
Before measurement, use column placement. Let the Preview column and
its handle claim space first. Dock a shown, pinned Fields Panel only
when its minimum width and the editor's 360 px width both fit beside
the Preview. Count any handle width the host adds. Below the editor,
clamp Preview height to leave the editor 320 px for its controls and
source. Derive these limits from the measured view so saved sizes
can apply again when the view grows.

Use one sizing rule for drag, arrows, Home and End, the size menu,
and double-click reset. Start increments from the drawn size, account
for reading direction, and keep space for the other visible column.
A drag previews the size on the region's own style and saves it when
the drag ends. Use the current model size for each key press so rapid
presses each count. The size menu reaches every handle without a drag
and disables actions at their limit or default.

Use a labeled separator for each handle. Its orientation describes
the line it draws. Report the drawn size on the handle and announce a
menu resize separately because it leaves focus in the menu. If a dock
that held focus disappears, return focus to the Fields action. A
development cleanup replay on a dock that still stands keeps its
focus. Keep insertion announcements outside the Fields popup so
closing it does not hide them from the live region.
[Panel placement](../../packages/template-workbench/src/obsidian/workbench-ui/panel-layout.ts) · [Panel handles](../../packages/template-workbench/src/obsidian/workbench-ui/panels.tsx) · [Panel size menu](../../packages/template-workbench/src/obsidian/workbench-ui/panel-menu.ts)

Name the docked panel and popup by their visible title. The Fields
action discloses the region currently open. A user-opened panel
focuses search and falls back to its pin button before there is an
Item. A restored dock leaves focus alone. An unavailable pin uses
`aria-disabled` so it retains focus and can explain its state.
In the panel, Escape closes details, then clears search, then passes
to the host. An active input method owns Escape. The panel's live
region describes insertion and explains when there is no insertion
target. Name field rows by their label and describe them by their
value.
[Fields Panel](../../packages/template-workbench/src/obsidian/workbench-ui/fields-panel.tsx)

### Item row and result display

Place one shared Item row above the editor and both panels, because
they read the same choice. Hide the old Item's example when that
choice changes, even if the new data is still loading. While the same
Item's source is edited, keep its previous example until the new
result lands. A Properties diagnostic with a row position belongs to
that row. A whole-surface failure can retain the last output from
that surface. A failure earlier in the pipeline can leave a surface
unavailable without blaming its template.

Keep stale and failure notices visible while the host's Markdown
renderer works. Only the output waits for that renderer. Leave the
file name to a host header if it already shows it. Show the final
Properties fold in the note preview. Offer Show problem when the
editor is available. A parser failure opens the editor's findings
because no render diagnostic exists.
[Example state](../../packages/template-workbench/src/obsidian/workbench-ui/example-state.tsx) · [Item row](../../packages/template-workbench/src/obsidian/workbench-ui/item-row.tsx) · [Preview result](../../packages/template-workbench/src/obsidian/workbench-ui/result-column.tsx)

Use one list item formatter for the tree preview, list shape, and insertion snippets. A list property uses the joined form. A loop snippet emits Markdown list lines. The Workbench Item selection carries either the built-in Sample Item ID or an Item key supplied by the host.

Use the same pending-result rule for Preview, Properties, and Name. A dependency hold drops in-flight work and identifies any shown result as stale. A refused document is a failed check and can retain output from the last successful render. A new input cancels a pending debounce. The scheduler also supports hosts whose render completes within the same turn that starts it.

### Fields popovers and insertion

Give each leaf one Fields action and one inset native popover. Mount search content after the popover shows so the input can receive focus. A user dismissal informs the model, while a model-driven close needs no callback. Return focus to the action on dismissal. After an insert, let focus remain in the editor. Insert the selected field form at the placed caret, keep the panel open on Shift, and announce the inserted field. A missing insertion target changes the hint to explain how to place one. Bind Mod+Enter in the popover scope before Obsidian's global command sees it.

Show field details beside the row in a wide view and keep the child popover within the current leaf. Its key scope consumes Escape before the parent. In a narrow view, keep details in a fixed footer and let them yield space so at least one row and its sticky section heading remain visible. Put the snippet first and retain the detail controls at the foot while contents scroll. Use the visible label as the accessible name. Dock Fields when pinned and when the view has room. Preserve focus and the tooltip if the dock has to collapse.

Use the same labels and ordering for Completion and field discovery. Put common fields first and assign remaining fields to a single section. Use the native view title in a full pane and supply an internal title where a sidebar hides it. Keep Fields rows on one line, preserve the expanded value preview, and allow other Explorer rows to wrap. Use the selected-row data attribute for Obsidian's keyboard focus style and keep action controls visible on touch devices. Derive an accessible row name from its label rather than the tooltip.

Persist the user's panel visibility and dimensions. Derive placement from the measured view. An unpinned Fields Panel opens over the view without taking column space. Pin at the leading edge where the editor has room. Put Preview below the editor under the 56 rem column breakpoint. Count the handle line in the minimum editor width. Lay each divider against the pane before it and expose the panel as a named region.

Key Annotation examples by their source and Indexed Key so a refresh or reorder preserves the current choice. The Citation preview chooses an example set and Citation Variant. The Shared Partial preview chooses the caller through which the Partial runs. Let the Preview Panel title stay in its sticky row while the result owns its content and controls. Keep a hint about successful output in the same notice style as an out-of-date result. Failure notices preserve readable body text and put severity in the heading and the accent.

Measure the panels' own box below the shared Item row in the leaf's window. Preserve the last measurement while a background tab has no size. Replace the observer when a leaf moves windows. Keep Fields disclosure in sync with the dock or popover. Update Preview inputs when a Partial, bibliography, or originating note changes. A Preview of a sample or a new Item with no note cannot select Update once the result establishes that no note exists. Panel size menu actions provide grow, shrink, and reset without dragging and announce the new size. Export the root shown by an open Fields panel. Preserve the editor insertion caret across focus changes and map it through edits. Shift insertion keeps focus in Fields while the mapped caret remains available.

Restore older saved View descriptors by folding their separate Preview choices into the current model. A changed Item or editor root clears a temporary Fields root override. Give the Preview region a visible label reference because an Obsidian aria-label on the whole region opens a hover tooltip.

### Desktop state and window restore

Use the Workspace service to find and arrange dedicated windows. Apply view
state directly through each leaf. Read a deferred leaf's saved state first and
load possible matches so a restored editor can be reused. Show Preview in the
editor's own leaf and focus its window. Concurrent requests to arrange one
editor join the same operation. Register its completion handler before the
interruptible move so cancellation releases the entry.

Keep the loaded document, commands, Item read, and temporary Fields root in
the leaf registry. The host model owns this state and the Workbench model holds
reader choices. The shared Item read confirms a library selection resolves to a
top-level Item. Sample Items carry their own data and do not depend on Zotero's
revision. A disconnected database or a missing Item reports a failed read. A
missing selection reports an empty read. Explicit refresh and a changed Item or
Zotero revision replace the read; closing the leaf interrupts it and its
commands. A newer chooser replaces the earlier one. Keep previous Preview
output scoped to its Template Document.

Keep navigation for each Fields root and the collapsed sections while the leaf
lives so hiding the panel preserves them. An Item change resets navigation. The
note's annotation list explores the selected example or falls back to the
Item's first annotation. Put root choice, section state, export, and Indexed Key
in the same surface as the standalone Explorer. Show these actions in the
Fields header beside the pin. Insert at a valid caret in an editable document.
The shared Item row keeps space for its chooser, shows truncated names on
hover, and identifies built-in example data and the Partial's caller.

Decode saved Workbench settings independently. An omitted Item or annotation
preserves the current choice and a saved null clears it. A null Citation
example uses the chosen Item. Omitted panels and Preview height preserve the
leaf defaults. Clamp saved dimensions and derive the maximum Preview width
from current editor space. An older Fields column without a pin carries no
dock state. Restore transient selection and scroll only for the document and
Item that saved them, with independent decoding once that context is known.

[Desktop model](../../packages/template-workbench/src/desktop/view/model.ts) ·
[Fields panel](../../packages/template-workbench/src/desktop/view/fields-panel.tsx) ·
[Window layout](../../packages/template-workbench/src/desktop/view/layout.ts)

Close the native Item and annotation choosers when their Effect is
interrupted. A reader dismissal returns an empty choice to the caller.

Desktop walkthroughs wait for the panels and editor to reach the same
popout document before pressing controls. Keep Query Blocks as
placeholders in Preview without reporting valid Query text as a problem.

### Desktop layout and input proof

In the desktop cases, switch one Item and verify the editor, Fields,
and Preview together. Keep one chooser beside the Item name even
when the name truncates. A popout chooser belongs to its requesting
view even if the main window last had focus. Label the panels by
reference so Obsidian's tooltip handling leaves them alone. Check
consistent space around the tabs with and without docked Fields.

Measure Preview against the panels' container below the Item row.
The side column can exceed forty percent while the editor keeps
360 px and a one-pixel divider. At less than 56 rem, move Preview
below the editor. Keep its side width and lower height separately.
Use forty percent height when restoring a state that leaves height
out. Restore the dock pin, hidden state, and width. A legacy unpinned
column and a temporary Fields popover restore closed. Measure native
one-pixel dividers as part of the layout. The menu and keyboard can
resize without dragging and announce the result. Keep the Preview
header visible above scrolled content, and keep editor tabs within
the editor column.

Fields opens as a nonmodal inset popover when it is unpinned.
Changing width alone leaves it closed. Shift+Enter inserts while
keeping it open and focused, and Escape clears search before closing.
A press outside or a second press on its action closes it. Return
focus to the action when the clicked target takes no focus. Open
details by click or key, not hover. Display them beside the row in
a wide view or at the popover foot in a short view. Keep a complete
row and its sticky section header visible at high zoom. Escape
closes details before search and the popover. Copy keeps the panel
open. Insert dismisses the details and the popover. Keep details
within their leaf even in a split.

Dock a pinned panel at the leading edge while there is room. A docked
insert keeps the panel and focuses the editor. The Fields action
can hide that panel without clearing the pin. In the docked search
and details, Mod+Enter performs the local action without triggering
the reader's editor hotkey. Collapsing a section holds its header in
place, including at the end of the list. Re-expansion leaves a
previously selected row where it would appear without scrolling to it.

The Help menu opens at its view action. Preview and Fields own
their header actions. Preview contains its own settings and Fields
contains Item and Template Data actions.
[Template Workbench cases](../../packages/e2e/src/template-workbench.e2e.ts)
