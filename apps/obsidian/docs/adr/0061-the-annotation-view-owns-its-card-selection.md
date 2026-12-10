# The Annotation View owns its Card Selection; a bound reader is kept in step

Each Annotation View instance holds its own Card Selection: none, one, or several Annotation Cards, in every Follow Mode. A card click changes the view first. The reader the Follow Mode follows is kept in step with it: an Obsidian PDF view both ways, the Zotero Reader into the view only. This reverses the model of [#1146](https://github.com/aidenlx/zotlit/issues/1146) and [#1148](https://github.com/aidenlx/zotlit/issues/1148), where the reader owned the selection and the view mirrored it.

Under the mirror, a card could be selected only while an Obsidian PDF view was bound. Pinned, the Zotero Reader, and a Literature Note tab selected nothing, so no card-level control could depend on selection. Card-level editing ([ADR 0066](0066-the-comment-is-an-editable-field-on-a-card-selected-alone-and-in-the-mark-popup.md)) and group verbs both need a selection that exists without a reader.

## Considered Options

- **The reader owns the selection and the view mirrors it** (the [#1146](https://github.com/aidenlx/zotlit/issues/1146)/#1148 model, rejected): no selection without an Obsidian PDF view, and the Zotero Reader cannot take a selection from ZotLit ([ADR 0036](0036-local-api-enablement-is-a-guided-manual-step-in-zotero.md)), so its mode could never select.
- **The view owns the selection with no reader link** (rejected): the PDF and the list would disagree about what is selected, and a mark click would no longer find its card.
- **The view owns the selection; the bound reader is kept in step** (chosen): the view works alone, and a bound reader stays in step with it.

## Consequences

- A card click in the view changes the Card Selection. With an Obsidian PDF view bound, the reader lands quietly on the mark (a Mark Landing, no Mark Popup).
- A selection change reported by the bound reader, a clear included, replaces the Card Selection. So does each Zotero Reader push. While an editor is open on a card, the change waits and the latest reader state applies when the editor closes. A blur saves the card's comment editor and keeps it open, as Ctrl/Cmd+Enter does; Escape or a view gesture that changes the Card Selection saves and closes it. The card's tag editor follows the same rule: a blur ends the tag editing session with its one write and keeps the editor open for the next session ([ADR 0089](0089-annotation-tags-save-once-per-session-merge-by-name-and-draw-pending-proposals.md)).
- The Card Selection holds only cards the list draws. A Follow Mode change or an Attachment change clears the Card Selection; a filter change or a group collapse drops the cards it hides, so Delete and copy act only on cards in view ([#1497](https://github.com/aidenlx/zotlit/issues/1497)). A reader selection or a reveal of a card that shows only in a collapsed group selects nothing, and the bound Obsidian PDF view follows the smaller selection. A deleted Annotation leaves the selection. A card shown under two group headings is one Selected Card at two Card Places; ↑ and ↓ step through the places in the order the list draws them. Nothing persists.
- A card opens its full text and makes its comment an editable field only when it is selected alone ([ADR 0066](0066-the-comment-is-an-editable-field-on-a-card-selected-alone-and-in-the-mark-popup.md)). A card selected with others stays compact and offers no inline comment editor, as in Zotero's own sidebar, so no card is "primary"; it still shows its tag control, and pressing that control first selects the card alone and then opens its editor, so an editor never opens on a card in a group ([#1241](https://github.com/aidenlx/zotlit/issues/1241)).
- Pinned and a Literature Note tab bind no reader. Two views bound to the same Obsidian PDF view share a selection through that reader.
- Multi-selection uses Zotero's gestures: Cmd/Ctrl-click toggles a card, Shift-click takes a range in list order, and Cmd/Ctrl+A takes every visible card. Keys go through the view's `Scope`.
- The card list is a multi-select `grid` of `row`s that carry `aria-selected`, not a `listbox`, because each card holds controls and a `listbox` option cannot.

Give the grid a hidden accessible name so Obsidian does not show a tooltip across the list.

## Keyboard ownership and reader synchronization

Text fields and composite widgets own their own keys. Delete and Backspace both erase the selection when the list owns the key because some Mac keyboards use Backspace for the key labeled Delete.

Ignore the immediate echo of a selection the layout just sent so it keeps the Card Selection anchor and focus. When a filter, group change, or list update hides selected cards, prune them and share the reduced selection through the bound ZotLit PDF Reader, except while the reader has a selection waiting. Showing a pruned card again does not restore its selection.

A group key can contain arbitrary characters, so locate a Card Place by comparing its identity instead of interpolating it into a CSS selector.
