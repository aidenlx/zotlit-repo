# Menus and popovers are Obsidian's own primitives

Every menu and popover ZotLit shows is Obsidian's own `Menu` or popover, built imperatively from presentation data and shown from the gesture that opened it. This holds inside a Preact tree as much as in vanilla DOM: the Annotation View's toolbar, its Attachment picker, and an Annotation card's colour and tag menus each call an action that builds a `Menu`, the same way the card's overflow menu and the pane menu already did.

[ADR 0085](0085-pdf-annotation-marks-and-creation-toolbar-are-vanilla-dom.md) reached the same conclusion for the three surfaces inside Obsidian's PDF reader. This ADR carries it to every remaining surface, so no headless menu or popover library is used anywhere.

One kind of content stands outside that rule: a menu that filters as the user types. `Menu.addItem` takes a label and a callback, so a `Menu` holds no text input and no tickable row. Obsidian's own Bases properties menu is the proof — it builds its own element, its own dismissal and its own keyboard engine, and reaches for `Menu` nowhere. A menu of that kind is hand-built on Obsidian's own popover: `PinnedPopover` (`components/pinned-popover.tsx`) holds a `HoverPopover` open as the Mark Popup does, and Obsidian's `Scope` holds the keys. This is the same boundary [ADR 0065](0065-the-mark-popup-is-one-preact-root-on-obsidians-popover.md) draws inside the PDF reader, drawn again for content `Menu` cannot express. The Chooser, the Query View's toolbar popovers and its Results menu stand on it.

## Considered Options

- **A headless menu library dressed in Obsidian's classes** (rejected): the popup has to wear Obsidian's `.menu` class to inherit theme chrome, which puts it in a cascade fight with the app's own `.menu` rules. `app.css` sets `.menu { position: fixed; max-height: 100% }` at specificity 0-1-0; a `:where(.zt-menu)` override sits at 0-0-0 and loses. The popup then returns to `position: fixed`, leaves the positioner's flow so the positioner measures 0px tall, and — because the positioner carries a `transform`, making it the containing block — resolves `max-height: 100%` against zero. Measured in a running Obsidian 1.14.2: a 150 × **2** px box, four entries in the DOM, `overflow: hidden` clipping every one. The library also brings a second positioning engine beside Obsidian's, its own dismissal rules, and a portal that has to be told which window it is in.
- **Winning the cascade fight** (rejected): raising the override to `.menu.zt-menu` restores the menu, and was verified to. It leaves ZotLit permanently tracking two `.menu` properties Obsidian may change in any release, and leaves the second positioning engine and portal in place.
- **Obsidian's own `Menu`** (chosen): Obsidian owns placement, viewport clamping, dismissal, theme, chrome, and the window the gesture came from. No override, no portal, no positioner, and one fewer dependency. The Annotation View already renders the same Follow Mode entries into a native `Menu` in `pane-menu.ts`, so the entries were renderer-agnostic before this change.

## Consequences

- A menu opened from a control is anchored under the control, by `showMenuAtButton` in [Obsidian Kit](../../../../packages/obsidian-kit/src/menu.ts): `setParentElement(trigger)` plus a `showAtPosition` built from the trigger's rect and its own `doc`. This is what Obsidian's own `ViewHeader.onMoreOptions` does, and every member of it is public API. `showAtMouseEvent` stays for a genuine right-click, such as an Annotation Card's context menu.
- Anchoring to the element rather than the pointer is what makes a keyboard-activated control work: a click synthesised that way carries `clientX`/`clientY` of `0`, which `showAtMouseEvent` reads as the window's top-left corner. `setParentElement` also marks the trigger `has-active-menu` while the menu stands, so a theme can show it pressed.
- Passing the trigger's own `doc` puts the menu in the trigger's window; Obsidian otherwise falls back to `activeDocument`, which is the focused window rather than necessarily that one. A popout host needs no container wiring.
- A native `MenuItem` carries no tooltip, so a blocked entry states its reason in a `setIsLabel(true)` line beside it — `menus.ts` for the Follow Mode's pin. See [tooltip standards](../../policies/tooltips.md).
- The Chooser wears no `.menu` class, so the cascade fight above never starts. It takes Obsidian's menu chrome as variables instead — `--menu-background`, `--menu-border-color`, `--menu-border-width`, `--menu-corner-shape`, `--menu-padding`, `--menu-radius`, `--menu-shadow` — and carries its own theme hooks, one for the popup and one for the trigger, since a theme reaching `.menu` no longer reaches either. The same seven are what the public theme-hooks reference promises and what the End-to-end Run measures the popup against.
- A Chooser steps from its rows to a row's page in the same popup, as a Bases toolbar menu does, and a page's "…" actions open in a `PinnedPopover` rendered in the popup.
- ZotLit uses no HTML popover or top layer in Obsidian. An element in the top layer paints over everything on the body at any z-index, so Obsidian's tooltips, notices, menus and modals fall behind it, and each of those would need a workaround. `PinnedPopover` stays on the body at the menu layer: tooltips stand over it, and it stands over a modal.

## Query View controls

Keep disabled triggers in the tab order so their tooltip can explain the reason.

Use an unlayered rule with `revert-layer` to give toolbar utilities control of native buttons. Use the same rule for popover action rows so they can look like menu entries. Let popover sections own their padding and put scrolling inside the surface so an editor's tooltip can extend past its edge.

The Table column menu exposes drag moves and the double-click width reset as menu actions. Interpret left and right as physical directions, including in a right-to-left interface. Keep one Property page open at a time. Read the current view when each menu action runs because a save can change it while the menu is open.

Show the saved Display Name for an unavailable property and mark it as unused so the researcher can see the setting still exists.

Use a PinnedPopover directly for Results so the numeric input gets native arrow-key and Enter behavior. The count reflects the visible snapshot, including when the latest query failed and retained its previous rows.

The toolbar and sidebar use the same Match editor for Query View filters. Draw the toolbar version at the menu layer. Use browser suggestions for value fields because Obsidian's suggestions draw below that layer. Apply the Query View's field and button styles without changing Template Workbench's Match theme. Keep folded editors mounted.

The Annotation Card menu sets up its own entries before it calls extension listeners. Its colour submenu raises a separate event. Both events carry the full set of Annotations the action will affect. [Card actions tests](../../../../packages/annotations/src/obsidian/annot-view/actions.test.ts)

Keep header menu decisions in the presentation function and build the resulting groups as native Obsidian entries at the event that opened the menu. Use `setIsLabel` for reports so users can read them while the arrow keys skip them. The pane menu adds the header entries without a section because Obsidian separates those entries from its own sections. [Header menu](../../../../packages/annotations/src/obsidian/annot-view/menus.ts) · [Pane menu](../../../../packages/annotations/src/obsidian/annot-view/pane-menu.ts)

The Annotation View header reports its state inside a single press target for the header menu. Use a hidden label referenced by `aria-labelledby` so Obsidian does not put the sentence in a tooltip. The pane's More options button is inside a wrapper that appears in the side dock, where Obsidian hides the view header. The wrapper controls visibility because Obsidian's icon button sets its own display. [Annotation View header](../../../../packages/annotations/src/obsidian/annot-view/AnnotView.tsx)

A blocked colour submenu stays closed. Delete and Edit quoted text stay pressable when the capability blocks them so the press can show a reason.

## Annotation field editor Scope and menu

Push an Obsidian Scope while the embedded CodeMirror field has focus. Obsidian's editor hotkeys otherwise go to `workspace.activeEditor`, which can still be the Markdown note behind the card. Use the user's bold and italic bindings for Zotero formatting. Stop further Obsidian lookup for other registered editor hotkeys and leave their DOM events for CodeMirror. Commands that do not act on an editor, including mobile toolbar actions, keep their normal app keys. Normalize stored physical letter keys before registering them. The host behavior is in Obsidian 1.14.2's `Commands.addCommand` and `HotkeyManager.onTrigger`.

## Pinned surface placement and lifetime

Reposition on size and scroll changes. Use an independent resize observer for filtered content because Obsidian's observer stops after ten callbacks.

Mount the content on first open and keep it between openings in the same document. Remount it after an anchor moves to another window because editor state belongs to a document. Register layout-effect cleanup so a popup opened and unmounted in one frame still closes.

A targetless popover chooses its owner document independently of the current focus. On Obsidian 1.15.1, native placement uses `activeDocument` each time, so temporarily use the owner document for that call. A targeted popover uses the target's document. Cancel the native show timer on the main window and show immediately when needed. On that version, the click following a pointer release dismisses a popup whose show delay is still armed. [Pinned popover](../../../../packages/obsidian-kit/src/components/pinned-popover.tsx) · [Native popover adapter](../../../../packages/obsidian-kit/src/hover-popover.ts)

## Focus and drag scopes

Let an inner surface hold its own Obsidian Scope while focused. The enclosing surface pushes its scope during focus capture, so the inner surface can push after it. Release on blur, migration, or disposal. Reacquire on focus in the current window. A pinned popup leaves composing Escape to the input method and lets content handle an ordinary Escape before dismissal. A keyed registration for the popup's page keys stops Obsidian lookup while leaving the DOM event available.

Hold Escape in the drag's Scope so it cannot also change the underlying view selection.

## Chooser rows and search

Keep query filtering, selection and highlighting in the pure Chooser logic module. Pass the fuzzy matcher in so the logic stays host-free.

Keep the leading glyph column aligned and use a styled check with `aria-selected` instead of a nested focusable checkbox.

## Chooser focus and navigation

Keep the search input as text so a native search control does not swallow Escape to clear itself.

Push the session Scope for one open. Use layout effects so the rows and Scope are committed before native key dispatch, and let installed handlers read a ref updated in the current render. Keep field undo and redo native and stop propagation at the popup edge so app surfaces outside cannot act on it.

## Chooser pages and appearance

Enter in a text field moves focus to the page, saving on blur, and requests form submission. Recheck pending text on page disposal because DOM removal need not fire blur. Read the latest input event for a save that arrives before its render. An inner page menu or editor popup pushes its own Scope so it receives Escape first.

Keep a blocked trigger focusable and give it a reason tooltip. Reset Obsidian's unlayered button and search styles where they would override the Chooser design, and take menu sizing and colors from theme tokens with divider fallbacks. Leave the root unclipped for nested menus and tooltips. Inline field labels use `aria-labelledby` to avoid duplicate activation and cascading tooltips.

### Single-value selection and compact controls

Use a Chooser for the single-value Select.

From the trigger, either vertical arrow opens the list and a printable key opens it with that query. Tab or Shift+Tab out closes it so its Scope cannot hold keys from the newly focused control. Let a trigger press close through the normal toggle instead of closing on the press's focus transfer.

Override the native unlayered whitespace, font and alignment rules only where required. Draw borders in the same layer because the native button reset outranks utility divides.

Reuse the host icon's exact classes so a bare icon name cannot collide with a host class such as `external-link`.

## Native Menu anchors and extension events

A live trigger gets the native active-menu mark for theme styling, dismissal
when the trigger disappears, and toggle behavior on a second press. A menu
hangs off the document body, so an enclosing surface looks for that mark on its
own controls to identify its open menu. For an async file-menu action, capture
the rectangle and document during event dispatch because `currentTarget` is
cleared after the callback yields. A captured anchor does not attach a trigger.
[Menu anchors](../../../../packages/obsidian-kit/src/menu.ts)

The owning feature declares a menu's payload by merging `ZotLitMenuEvents`.
Use one section list for the feature's entries and the native display order.
The empty string identifies the unnamed section, and the danger section holds
irreversible actions. Add the feature's own entries, register the section
order, and then raise the workspace event before showing the Menu. Listeners
add to that same Menu synchronously so entries appear in their named sections.
An entry's click handler can run asynchronous work. [Menu extension events](../../../../packages/obsidian-kit/src/menu-events.ts) · [Annotation View example](../../../../packages/annotations/src/obsidian/annot-view/actions.tsx)

## Obsidian keymap fixture

Mirror Obsidian's Scope lookup in tests. A null modifier list matches any
modifiers, and an empty list matches a bare key. Try registrations in order.
A keyed or modifier-specific match ends lookup even if it returns undefined.
An undefined response from a catch-all permits further lookup, including the
parent Scope. Only false consumes DOM delivery. Give the Scope the focused
event target before dispatching to the page. This models the lookup and DOM
delivery separately, as in Obsidian's `Scope.handleKey`. [Keymap fixture](../../../../packages/obsidian-kit/src/__fixtures__/keymap.ts)

## Shared sidebar layout

Supply App Context when mounting a view that uses shared controls. Their
Scopes need the App's parent Scope and keymap, which the rendered element
cannot provide. Fail at render without the context so missing keyboard
behavior is visible during development. Bind a ResizeObserver to the window
that owns the elements it watches. Rebind on window migration, and allow a
test window to omit the observer. [App Context](../../../../packages/obsidian-kit/src/app-context.ts) · [Resize observer](../../../../packages/obsidian-kit/src/observe-resize.ts)

Use tooltip attributes when Obsidian's delegated pointer listener can supply
the native tooltip without a ref effect. Share a structural keyboard event
between React and native listeners for Enter and Space activation. For
nested native menu controls, mark a handled click by its DOM event so an
ancestor can stand down while the window still receives the event and can
dismiss the menu. [Control helpers](../../../../packages/obsidian-kit/src/utils.ts)

## Native control contracts

Use a text input inside a popup when Escape should dismiss the surface on its
first press. A search input clears its text first and keeps that key. Both
use the native styling and the component's own clear affordance. Give a
Toggle its visible label's ID to avoid the hover tooltip that Obsidian adds
for an aria-label. A Color control's value is a hex string.
[Control wrappers](../../../../packages/obsidian-kit/src/components/obsidian)

Obsidian's Menu pushes a Scope after placement and pops it on hide. It takes
the arrows and Enter. Escape hides the Menu and continues through dispatch.
Use the native submenu method to get the child Menu. Suggestion popups put
their element on the document body and may expose a chooser. Selection
index minus one clears that chooser's highlight. The editor suggest API can
activate its highlighted item as Enter would. The hover popover's focused
flag keeps a targetless popup open. Its native show callback places it before
claiming the parent and loading. Placement uses inline top or bottom style,
and native resize triggers placement again. A static point overrides the
target's boxes and null restores target-based placement.

### Native shell and retargeting

Reset chrome on the unlayered native popover shell so the inner Pinned
Popover can supply its own styles. Give both the shell and its body
content-driven width so Obsidian's fixed-width note-preview child rule does
not apply. Let native placement move the popup back on screen. Keep
overflow visible so tooltips can draw past the surface, and put the shell
at the menu layer over modals. [Pinned Popover styles](../../../../packages/obsidian-kit/src/components/pinned-popover.css)

Move both bound mouse listeners when retargeting the same native popover.
Use the native transition to restore a hiding popup and clear its hide timer.
A still-opening popup retains its enter timer. Consumers update the content
and place it again after each swap because the native resize watcher stops
after ten callbacks.
[Singleton popover](../../../../packages/obsidian-kit/src/singleton-hover-popover.ts)

## Item picker opening and selection

Keep the picker and its backdrop transparent while it waits for the first
answer so the first frame can include rows. After
100 ms, show a loading row while waiting. Use the owning window's timer and
start the gate before the native open callback requests suggestions.

Obsidian can leave old rows visible while a new answer is pending. Mark the
list busy. Drop clicks on those rows, and let Enter wait and choose the first
row of the current answer. Give the modal an Enter handler above the list's
Scope so Enter works before any rows exist. Leave IME composition and other
keys to the native controls. If another query supersedes a waiting answer,
follow the new one. Closing cancels the pending choice. Distinguish Items with
the same title by Indexed Key. Native SuggestModal closes before reporting a
choice, so suppress the dismiss value on that path.
[Item picker](../../../../packages/plugin-services/src/obsidian/item-lookup/search-modal.ts) · [Current answer](../../../../packages/plugin-services/src/obsidian/item-lookup/current-answer.ts) · [First answer](../../../../packages/plugin-services/src/core/item-lookup/first-answer.ts)

## File menus and Indexed Keys

Feature segments add entries synchronously in the native
menu construction tick. Their actions can await work.

The Literature Note, Annotation View, and Template Data Explorer use one
action to copy an Indexed Key. Set a section for its menu entry only on menus
that group by section. Obsidian sorts sectioned entries first, so an
unsectioned menu needs this entry to remain unsectioned to preserve the
placement intended by the caller.
[File menu](../../../../packages/plugin-services/src/obsidian/file-menu.ts) · [Indexed Key menu](../../../../packages/plugin-services/src/obsidian/indexed-key/menu.ts)

## Host sections and pane dividers

Obsidian registers section order before plugin entries arrive. Use its registered section names for file menus, tab header menus, and view menus so actions stay with their peers. An unregistered section falls below Delete. The file explorer has no pane section. Put creation actions beside the native creation actions and apply the warning treatment to destructive entries. This ordering was checked on Obsidian 1.14.4 against the file context menu, tab header menu, and view header menu.

Use Obsidian's divider variables for the shared pane divider.
