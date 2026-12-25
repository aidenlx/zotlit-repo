# Write a literature note

From a paper in the Library View, the user writes a literature note: ZotLit asks for a profile, creates the note from the profile's template in the profile's folder, and opens it.

## Sub-features

- `write-note` creates and opens the note of the selected paper.
- `choose-profile` asks which literature note profile to use when there is more than one.

## How to get to it (user POV)

- Select a paper in the Library View and choose "Create literature note" on its card.
- Run "ZotLit: Open or create literature note for this PDF" in a ZotLit PDF.

## Driving it with mise run walk

Preconditions:

- The Library View shows the details of "Why Most Published Research Findings Are False" ([Library search](./library-search.md)).
- No note `literatures/ioannidis2005.md` exists: `eval 'app.vault.getFileByPath("literatures/ioannidis2005.md") === null'` prints `true`.

- **Write.** Run `mise run walk click '{"role":"button","name":"Create literature note"}'`. A profile chooser opens; `look .modal-container` lists the profiles "Default" and "Books".
- **Choose the profile.** Run `mise run walk press Enter` to take the selected "Default" profile.
- **Proof.** `eval 'app.workspace.getActiveFile()?.path'` prints `literatures/ioannidis2005.md`. Read the file with `eval '(async () => app.vault.read(app.vault.getFileByPath("literatures/ioannidis2005.md")))()'`: its front matter has `citekey: ioannidis2005` and `zotero-key: DMIANART`.

## Gotchas

- The note path and template come from the profile. "Books" writes to `books/` with another template.
