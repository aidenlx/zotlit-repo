# Library search and item details

The Library View lists the papers of the Zotero library. The user searches by author, title or other words, selects a paper, and reads its details: actions, collections, tags, files and annotations.

## Sub-features

- `search` filters the list as the user types and shows the number of matches.
- `details` shows the selected paper's card with its actions.

## How to get to it (user POV)

- Run "ZotLit: Open Zotero library", or choose the ZotLit ribbon icon.
- Type in the "Search papers" box at the top of the view.

## Driving it with mise run walk

Preconditions:

- The Library View is open (`mise run walk command zotlit:open-library-view`).

- **Search.** Run `mise run walk fill '{"role":"textbox","name":"Search papers"}' Ioannidis`. `look '.workspace-leaf-content[data-type=zotlit-library]'` shows `heading "2 matches for “Ioannidis”"` and `group "Why Most Published Research Findings Are False"` rows.
- **Open the details.** Run `mise run walk click '{"role":"group","name":"Why Most Published Research Findings Are False"}'`. The card shows `heading "Why Most Published Research Findings Are False"`, `button "Open PDF"`, `button "Write literature note"`, and the tags `methodology` and `research-practice`.
- **Proof.** The step screenshots show the match count and the card. `look` output is the text proof.

## Gotchas

- The Fixture library has this paper twice, so a search shows two rows with the same name. Add `"nth": 1` for the second.
- While a search shows results, sorting is off; the Sort button says so.
