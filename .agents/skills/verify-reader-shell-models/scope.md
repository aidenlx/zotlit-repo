# Scope of the reader shell model

## Bounds

- One reader. Each config sees its whole graph: there is no count that ends a run.
- `design-phone` has the two sizes of a phone, `design-pane` the three of a pane, and `design-fold` all five. Obsidian counts a window of a tablet under 600 px as a phone, and an Android phone that unfolds as a tablet, so a size can become each other size. A foldable iPhone stays a phone when it unfolds.
- A neg control has only the sizes that its fault needs.
- One mark, one passage, one search. Two marks differ in no rule.
- A pane has touch, a trackpad and a keyboard at the same time.

## What the model assumes

- One event is one step: all that the code does before the browser gets control back. `FormFollows` and `PassageFound` come in a later task. Before `PassageFound`, each event can come. Before `FormFollows`, only outside events can: `step()` refuses what the person presses in that moment.
- The caller sends an event only for what is on the screen. `step()` gives the same state back for one that is not offered.
- The caller sends `go-back` for a press on the Back of the reader. It sends `host-moved` for each step that Obsidian made in the history of the tab, back or forward: an arrow in its bar, Mod+Alt+Left or Right, the swipe from the left edge of an iPhone, Android Back. No other event says that the paper moved, so without it Back and the search for a passage stay.
- The caller sends no `host-moved` for a link that opens (`link-arrives` for a passage, `page-link-arrives` for a page or a mark) or for a passage that was found: it would end the landing. The step that `go-back` asks Obsidian for can send it, because it changes nothing then.
- The caller sends Android Back as `escape` when something is open, and as `go-back` when the Back of the reader is on the screen. Else Obsidian takes it.
- The caller sends the event of a `wait` effect again after the next step, if it is still true. The model lets the event come at each later step. A passage that is found for an older link is not true any more: the caller drops it.
- A press on another tab or another part of the window ends the writing with a save, as `GoBehind` does. An arrow of Obsidian needs no `end-writing` first: `host-moved` saves the words and closes the card.
- Each `resize` gives the size of the pane in its layout. A pane with no width gives `null`, and nothing changes. The model has no step for that; `machine.test.ts` checks it.

## What the model leaves out, and what checks it

| Left out | Checked by |
| --- | --- |
| The effects of `step()`: the save, the end of the selection, the bars of Obsidian, the later task, the wait | `machine.test.ts` has a case for each kind of effect, but not for each event that gives it |
| What a payload means. The replay compares the results of all payloads of an event together, so it cannot tell a finger from a mouse | `machine.test.ts` |
| The widths at which a size starts, and what the shell reads from the pane, the pointer and the lower edge | `form.test.ts`, `input-kind.test.ts`, `free-area.test.ts` and `surroundings.test.ts` |
| Which tool is in the hand, and what its owner hears | `shell.test.ts` and `removal.test.ts` |
| How long a message stays, and when Back ends | nothing yet: the caller sends `message-ends`, `target-leaves` and `target-returns` |
| That a step in the history of the tab gives one `host-moved`. Obsidian makes such a step only to another file, whose reader is a new one, or to an older entry of the same file from the menu of its arrow | `__fixtures__/view.browser.ts` for the step that the view passes on |
| The menus of Obsidian and the list of the extensions: they stand over each form and end by themselves | nothing yet |
| The cards of sources and figures, and a look by hover | nothing yet |
| The window of a conflict, a library that refuses a change, and a message inside the list | nothing yet |
| Writing in a row of the list | nothing yet |
| Dragging the ends of the chosen words | nothing yet |
| Back at a fixed place for a screen reader | nothing yet |
| The next start opens the list as the person left it | `machine.test.ts` for the state at the start, and the journey of the restored PDF tabs |
| The closed line "needs you" stays closed at the next start | nothing yet |
| Focus, and which thing Escape reaches when the focus is in Obsidian | nothing yet |

## Accepted gaps

- A tablet in a window under 600 px has the form of a phone and can have a keyboard. There the keys for the search, Display, the tools and the list work at rest only. The search also works from the chosen words and from the line of a link.
- A pinned list that floats for want of room, or its sheet, does not come back with the room when another thing took its place, such as the card of a mark or a tool. Only a list that went for want of room or for another place of the paper comes back.
- An answer that waits can wait for as long as something is open. `AnswerClosesNothing` promises only that it closes nothing.
- On the wide form, a list that opens beside the paper closes nothing, so the chosen words and their steps stay.
