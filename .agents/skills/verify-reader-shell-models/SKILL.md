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
| EachHasAnExit | What is open has a button that closes it, or goes by itself. |
| EscapeReachesRest | Escape again and again brings me back to the paper. |
| ChosenWordsHaveSteps | Words that I chose show what I can do with them. |
| TypedWordsAreSaved | Words that I typed are saved before their field goes. |
| OnePageNumber, PageNumberStays | The page number is on the screen, in one place. |
| OneBack | Back after a link is in one place. |
| HostBarsComeBack | The bars of Obsidian are out when I ask for them, and in each other tab. |
| NeedLineIsQuiet | "Needs you" shows only when nothing is open. |
| NothingTakesTheField, NothingTakesTheQuery | Nothing that I did not ask for takes the field in which I type. |
| AnswerClosesNothing | An answer that comes late closes nothing. |
| FormKeepsTheWork, FormKeepsWhatIsOpen | A turn of the phone or another width of the pane keeps what I have open. |
| ClosedStaysClosed, ListFloatsOnRequest | A list that I closed stays closed, and it covers the paper only when I open it there. |
| TabKeepsWhatIsOpen | Another tab in front changes nothing here. |

## Covered code

The replay compares both files with the model in each run, so they need no sync commit. An action of the model is the event with the same name, a field of `s` is the field of `ShellState` (`host` is `hidesHostBars`).

| File | What the model describes |
| --- | --- |
| `packages/pdf-reader/src/core/shell/state.ts` | `ShellState`, `openThings`, `isAtRest`, `isTyping`, `hidesHostBars`, `isNeedShown`, `pagePlace`, `backPlace` |
| `packages/pdf-reader/src/core/shell/machine.ts` | the state that `step()` gives for each event. `machine.test.ts` checks its effects |

## Run

```sh
mise run models -- ReaderShell                          # each config
node packages/pdf-reader/scripts/replay-reader-shell.ts # the model against the code
```

The replay reads the whole graph of each `design` config from TLC and sends each event to `step()` in each state. It ends at the first difference and prints the shortest way to it.

## After a change to covered code

1. Run the replay. No difference: the model still describes the code, and the promises hold.
2. A difference that you want: change the model, then run both commands. What the code does before the browser gets control back stays one action.
3. A difference that you do not want is a defect of the change. The printed events lead to it.
4. A new event needs an action with its name in the model, and a row in `payloadsOf` of the replay. A new field needs the same name on both sides.
5. Change a rule only for a promise that changed on purpose. Never weaken a rule to make a run pass.
6. A new rule needs a broken variant in `Faults` and a neg control that breaks it. Update [MANIFEST.md](../../../packages/pdf-reader/models/MANIFEST.md) with each config, and with the reason of each new difference between the small forms and the wide form.

A config that expects `breaks` and now holds has lost its ability to fail: find what made the rule unreachable before you change the Expected column.

## Scope

[scope.md](scope.md) gives the bounds and what the model leaves out: read it before you trust a pass.
