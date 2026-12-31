---
name: verify-reader-shell-models
description: "Check a change to what opens, closes or stays on the screen of ZotLit Reader against the TLA+ model ReaderShell in packages/pdf-reader/models. Use when a change touches a file that this skill lists as covered, the model, a config or MANIFEST.md, or when a model check or the replay fails."
---

# Verify the reader shell model

A researcher reads a PDF on a phone, in a narrow pane or in a wide pane. The steps of the chosen words, the card of a mark, the search, Display, the list, a tool, the line of a link and the messages share that screen. The TLA+ model ReaderShell tries each order of what the person presses, taps and types, of the size of the pane, of the other tab, and of the answers that come late.

## The promises

| Rule | Promise to the reader |
| --- | --- |
| OneThingInTheBar | On a phone and in a narrow pane the bar shows one thing at a time. |
| WideCombinations | In a wide pane nothing covers another thing: only what has a place of its own stands beside something. |
| FiveThingsInTheBar | At rest the bar has the list, the search, the tools, Display and, on a phone, Obsidian. |
| SearchFromTheWords | From words that I chose, and from a link whose passage is not there, the search is one press away. |
| EachHasAnExit, EscapeReachesRest, EscapeClosesOne, EscapeClosesThePanelFirst | What is open has a button that closes it, or goes by itself. Escape closes one thing at a time, and brings me back to the paper. |
| NoDeadEnd | There is always something that I can do. |
| ChosenWordsHaveSteps | Words that I chose show what I can do with them. |
| TypedWordsAreSaved | Words that I typed are saved before their field goes. |
| NothingTakesTheField, NothingTakesTheQuery, ScrollKeepsTheField | Nothing that I did not ask for takes the field in which I type, and scrolling does not either. |
| UndoAfterDelete | A mark that I deleted can come back, also after a turn of the phone. |
| OnePageNumber, PageNumberStays | The page number is on the screen, in one place. |
| BackOnlyAfterALink, OneBack, BackIsInSight, BackCanBePressed, BackGoesWhenUsed | After a link in the text, Back is in one place where I see it, and it works. It goes after I used it or went elsewhere, also with an arrow of Obsidian. |
| HistoryKeepsTheSearch | When I look at a hit and go back, my words and the results are still there. |
| LinkClosesTheSearch | A link, or a row of the list, takes me to another place and closes the search. |
| HostMoveNeverWaits | An arrow of Obsidian, its key and the swipe from the edge count at once, also while I write. |
| NothingOutlivesItsOwner | When a plugin goes, its tool, its card and its message go with it at once, and the words that I typed in its card are saved. |
| StepsGoWithTheWords | When the words that I chose go, as when a sync replaces the PDF, their steps go at once too, also behind another tab. |
| ToolGoesAlone | A plugin that puts its tool down closes the tool and nothing else, so a card in which I write stays. |
| HostBarsComeBack, ReaderBarComesBack, ArrowKeepsItsBar | The bars of Obsidian are out when I ask for them, and in each other tab. Its arrows leave them out, and a button brings the bar of the reader back. |
| NeedIsTold, NeedLineIsQuiet | "Needs you" shows when nothing is open, and only then. |
| PressedLinkNeverWaits, GoingEndsTheLanding | A link that I press in a note opens at once. When I go elsewhere before its passage is found, I stay there. |
| AnswerClosesNothing | An answer that comes late closes nothing. |
| FormKeepsTheWork, FormKeepsWhatIsOpen | A turn of the phone or another width of the pane keeps what I have open. The bar of a small form has one place, so of several things it keeps the first. |
| ClosedStaysClosed, ListIsWished, PinnedListReturns, JumpKeepsTheList, DockedListStays, ListFloatsOnRequest | A list that I closed stays closed. A pinned list goes when it has no room and comes back with the room, also when I opened it as a sheet, and when I jumped from it in the meantime. Beside the paper it stays when I jump. A list covers the paper only when I open it there. |
| TabKeepsWhatIsOpen | Another tab in front, and the way back, change nothing here. |

## Covered code

The replay compares both files with the model in each run, so they need no sync commit. An action of the model is the event with the same name, a field of `s` is the field of `ShellState` (`host` is `hidesHostBars`).

| File | What the model describes |
| --- | --- |
| `packages/pdf-reader/src/core/shell/state.ts` | `ShellState`, `openThings`, `isAtRest`, `isTyping`, `hidesHostBars`, `isNeedShown`, `pagePlace`, `backPlace` |
| `packages/pdf-reader/src/core/shell/machine.ts` | the state that `step()` gives for each event. The replay reads no effect: `machine.test.ts` has a case for each kind |

## Run

```sh
mise run models -- ReaderShell                          # each config
node packages/pdf-reader/scripts/replay-reader-shell.ts # the model against the code
```

The replay reads the whole graph of each `design` config from TLC and sends each event to `step()` in each state. It ends at the first difference and prints the shortest way to it. It also fails for an action with no event of the code, and for an event with no step of the model.

## After a change to covered code

1. Run the replay. No difference: the model still describes the code, and the promises hold.
2. A difference that you want: change the model, then run both commands. What the code does before the browser gets control back stays one action.
3. A difference that you do not want is a defect of the change. The printed events lead to it.
4. A new event needs an action with its name in the model, and a row in `payloadsOf` of the replay. A new field needs the same name on both sides.
5. Change a rule only for a promise that changed on purpose. Never weaken a rule to make a run pass.
6. A new rule needs a broken variant in `Faults` and a neg control that breaks it. Give the neg control the fewest `Sizes` that show the fault, because each size makes the run longer. Update [MANIFEST.md](../../../packages/pdf-reader/models/MANIFEST.md) with each config, and with the reason of each new difference between the small forms and the wide form.

A config that expects `breaks` and now holds has lost its ability to fail: find what made the rule unreachable before you change the Expected column.

## Scope

[scope.md](scope.md) gives the bounds and what the model leaves out: read it before you trust a pass.
