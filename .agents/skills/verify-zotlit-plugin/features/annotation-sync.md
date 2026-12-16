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
- **Edit in Obsidian.** Run `mise run walk click '{"role":"button","name":"Add tags","within":"[data-zotero-annotation-key=Q8ZR4TDH]"}'`, `mise run walk type teaching`, `mise run walk press Enter` and `mise run walk press Escape`. The card shows the tag "teaching".
- **Proof in Zotero.** The command of the precondition prints `[{"tag":"teaching"}]`.
- **Edit in Zotero.** Run `zotero 'await (async () => { const a = Zotero.Items.getByLibraryAndKey(Zotero.Libraries.userLibraryID, "PUPR5FG5"); a.annotationComment = "Use in the methods lecture"; await a.saveTx(); return a.annotationComment; })()'`.
- **Proof in Obsidian.** `mise run walk sees '{"textIncludes":"Use in the methods lecture","within":"[data-zotero-annotation-key=PUPR5FG5]","any":true}'` succeeds.

## Gotchas

- The card shows a new tag before Zotero has it. When the save fails, the card keeps the tag under "Unsaved tags", with "Save tags" and "Discard". Only the read in Zotero proves the save.
- This recipe edits a tag in Obsidian and a comment in Zotero. It does not prove a color or a comment that the user edits in Obsidian.
- Text of a card is not a control, so `sees` needs `"any": true` to find it.
- The walk starts with the permission to edit, so this recipe does not show Zotero's permission window. The cases "Allow leaves ZotLit read-only" and "a dismissed Zotero dialog" of `paired-annotation-sync.e2e.ts` cover it.
- The walk verbs drive Obsidian only. The Zotero step saves the item through Zotero's own API, which sends the same notification as an edit in its window; it does not prove a click in Zotero.
