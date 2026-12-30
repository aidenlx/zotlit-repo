# Scope of the reader shell model

## Bounds

- One reader. Each config sees its whole graph: there is no count that ends a run.
- `design-phone` has the two sizes of a phone, `design-pane` the three of a pane, and `design-fold` all five. A window of a tablet under 600 px is a phone to Obsidian, so a size can become each other size.
- One mark, one passage, one search. Two marks differ in no rule.
- A pane has touch, a trackpad and a keyboard at the same time.

## What the model assumes

- One event is one step: all that the code does before the browser gets control back. `FormFollows` and `PassageFound` come in a later task, so other events can come before them.
- The caller sends an event only for what is on the screen. `step()` gives the same state back for one that is not offered.
- The caller sends the event of a `wait` effect again after the next step, if it is still true. The model lets the event come at each later step.
- A press on another tab or another part of the window ends the writing with a save, as `GoBehind` does.
- Each `resize` gives the size of the pane in its layout. A pane with no width gives `null`, and nothing changes. The model has no step for that; `machine.test.ts` checks it.

## What the model leaves out, and what checks it

| Left out | Checked by |
| --- | --- |
| The effects of `step()`: the save, the end of the selection, the bars of Obsidian, the later task, the wait | `machine.test.ts` |
| The widths at which a size starts | nothing yet: the code that measures the pane is not written |
| How long a message stays, and when Back ends | nothing yet: the caller sends `message-ends`, `target-leaves` and `target-returns` |
| The menus of Obsidian and the list of the extensions: they stand over each form and end by themselves | nothing yet |
| Focus, and which thing Escape reaches when the focus is in Obsidian | nothing yet |

## Accepted gaps

- An answer that waits can wait for as long as something is open. `AnswerClosesNothing` promises only that it closes nothing.
- On the wide form, a list that opens beside the paper closes nothing, so the chosen words and their steps stay.
