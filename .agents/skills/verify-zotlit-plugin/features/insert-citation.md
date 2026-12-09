# Insert a citation

In a Markdown note, the user inserts a citation to a Zotero paper: a suggester lists the library, the user types to filter it, and Enter inserts a Pandoc citation such as `[@ioannidis2005]`.

## Sub-features

- `insert-citation` inserts a complete Markdown citation at the cursor.
- `start-citation` starts a citation that the user completes by typing.

## How to get to it (user POV)

- Run "ZotLit: Insert Markdown citation" from the command palette in an open note.

## Driving it with mise run walk

Preconditions:

- A note is open in the editor. Create one with `eval '(async () => { await app.vault.create("walk-citation.md", ""); return "ok" })()'`, then run `mise run walk open walk-citation.md`.

- **Open the suggester.** Run `mise run walk command zotlit:insert-citation`. `look .prompt` lists the papers with author and year.
- **Filter.** Run `mise run walk type Ioannidis`. `look .prompt` lists two rows, "Why Most Published Research Findings Are False … Ioannidis (2005)".
- **Insert.** Run `mise run walk press Enter`. Enter takes the first row, which is selected. The note shows `[@ioannidis2005]`.
- **Proof.** `eval 'app.workspace.activeEditor?.editor?.getValue()'` prints `[@ioannidis2005]`.

## Gotchas

- Right after Enter, `app.vault.read` of the note returned an empty string: Obsidian saves the file a moment after the edit. Read the editor value for the proof.
- The suggester rows have no role; locate them with `sel` and `textIncludes`, or use the keyboard.
- The Fixture library has this paper twice, so the filter shows two rows. This recipe proves the first one only.
- This map has no recipe yet for `start-citation` or for the alternate citation that the suggester footer offers with ⇧↵.
