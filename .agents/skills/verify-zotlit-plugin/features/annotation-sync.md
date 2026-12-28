# Edit annotations in Obsidian and Zotero

With Zotero running, the user reads a paper's PDF in Obsidian and edits its annotations in the Zotero annotations view. Zotero saves each edit, and an edit in Zotero shows in Obsidian with no action of the user.

## Sub-features

- `edit-in-obsidian` saves a tag, a color or a comment of an annotation card in Zotero.
- `edit-in-zotero` shows a change that the user makes in Zotero on the card.

## How to get to it (user POV)

- Open a PDF of the Zotero library in Obsidian, then run "ZotLit: Open Zotero annotations".

## Driving it with mise run walk

Preconditions:

- The session is a paired walk (`mise run walk start --paired`). Make a shell function of the `Paired Zotero:` command that it printed, with its container and port: `zotero() { docker exec <container> node packages/scripts/scripts/zotero-rdp.ts --port <port> "$1"; }`.
- The annotation has no tag yet: `zotero 'JSON.stringify(Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, "Q8ZR4TDH").getTags())'` prints `[]`.

- **Open.** Run `mise run walk open attachments/rougier-2014.pdf`, then `mise run walk command zotlit:open-annot-view`. The view lists the annotations of the PDF.
- **Open the reader in Zotero.** In Zotero's main window filter the library to the Fixture item `RUGIER24`: `mise run walk zotero click '{"role":"textbox","name":"Quick Search"}'`, `mise run walk zotero type RUGIER24`, and wait with `mise run walk zotero sees '{"role":"treeitem","textIncludes":"Ten Simple Rules for Better Figures"}'`. Double-click the paper: `mise run walk zotero dblclick '{"role":"treeitem","textIncludes":"Ten Simple Rules for Better Figures"}'`. Wait for the reader with `mise run walk zotero sees '{"role":"button","name":"Toggle Sidebar"}'`. If `mise run walk zotero look '[data-sidebar-annotation-id]'` lists no annotation cards, click `mise run walk zotero click '{"role":"button","name":"Toggle Sidebar"}'` and wait with `mise run walk zotero sees '{"role":"option","within":"[data-sidebar-annotation-id]"}'`.
- **Edit in Obsidian.** Run `mise run walk click '{"role":"button","name":"Add tags","within":"[data-zotero-annotation-key=Q8ZR4TDH]"}'`, `mise run walk type teaching`, `mise run walk press Enter` and `mise run walk press Escape`. The card shows the tag "teaching".
- **Proof in Zotero.** The command of the precondition prints `[{"tag":"teaching"}]`.
- **Edit in Zotero.** Run `zotero 'await (async () => { const a = Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, "PUPR5FG5"); a.annotationComment = "Use in the methods lecture"; await a.saveTx(); return a.annotationComment; })()'`.
- **Proof in Obsidian.** `mise run walk sees '{"textIncludes":"Use in the methods lecture","within":"[data-zotero-annotation-key=PUPR5FG5]","any":true}'` succeeds.
- **Edit in Zotero's reader with its own UI.** With the reader open and its annotation sidebar showing, select annotation `HRK7BG32` (its comment is `Making figures is hard :(`) with `mise run walk zotero click '{"sel":"[data-sidebar-annotation-id=HRK7BG32]"}'`. Click its comment field with `mise run walk zotero click '{"sel":"#HRK7BG32"}'`. Run `mise run walk zotero press Ctrl+a`, `mise run walk zotero type 'Edited in the reader'`, then click the reader's `Next Page` button, `mise run walk zotero click '{"role":"button","name":"Next Page"}'`, to leave the comment field. Wait with `mise run walk sees '{"textIncludes":"Edited in the reader","within":"[data-zotero-annotation-key=HRK7BG32]","any":true}'`. The command `zotero 'Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, "HRK7BG32").annotationComment'` prints `Edited in the reader`.

## Gotchas

- The card shows a new tag before Zotero has it. While Zotero is closed or refuses the edit, the card keeps the tag, and ZotLit sends it later, also after a restart. Only the read in Zotero proves the save.
- This recipe edits a tag in Obsidian and a comment in Zotero. It does not prove a color or a comment that the user edits in Obsidian.
- Text of a card is not a control, so `sees` needs `"any": true` to find it.
- The walk starts with the permission to edit, so this recipe does not show Zotero's permission window. [Zotero's permission window](zotero-permission.md) walks it.
- The API step saves the item through Zotero's own API, which sends the same notification as an edit in its window; the reader step uses `mise run walk zotero ...` with real clicks and typing in Zotero's window.
- A single click on an unselected annotation card selects it. Click its comment field after that to put the caret in the editor.
