# ZotLit plugin verification map

This folder is the maintained source for verifying the user-facing behaviour of the ZotLit Obsidian plugin. Read the index, then use the matching feature file as the recipe.

## Baseline preconditions

The heading "Driving it with …" of a recipe names its tool. For `mise run walk`:

- A walk session is open: `mise run walk start` printed `Walk session ready`, and the Doctor checks of [SKILL.md](../SKILL.md) pass. A recipe that reads or changes Zotero says that it needs a paired walk.
- The vault is the Fixture vault `e2e-fixture-vault-worktree`, or `e2e-paired-vault-worktree` in a paired walk, with the Fixture Zotero library.
- Each session starts from a new vault. A recipe that changes settings or files needs no restore inside the same session, unless a later recipe in that session depends on the old value.

## Driving conventions

- Run every action of a walk as `mise run walk <action>` from the worktree root.
- Locate by role and accessible name from `look`. Use `data-*` hooks only for controls without a name.
- Treat every command as literal. Keep quoted names unchanged.
- Use `eval` for setup and for reading proof, not for the step under test.

## Proof and skip reporting

- Capture the user action and the resulting state: the step screenshot, plus a read-only second view of the stored value.
- Record the feature file and the entry point with each piece of evidence.
- Report an unreachable path with the command you ran and the unmet precondition. Do not report an entry point as verified through a different path.

## Features

- [Welcome banner](./welcome-banner.md) covers the setup steps, Show steps and Hide steps, the saved choice and dismissal.
- [Library search and item details](./library-search.md) covers searching the library and opening a paper's details.
- [Write a literature note](./write-literature-note.md) covers creating a literature note from the Library View with a profile.
- [Insert a citation](./insert-citation.md) covers inserting a Markdown citation into a note.
- [Edit annotations in Obsidian and Zotero](./annotation-sync.md) covers an edit in Obsidian that Zotero saves, and an edit in Zotero's API or reader that Obsidian shows (paired walk).
- [Zotero's permission window](./zotero-permission.md) covers Allow, Always Allow and Deny in Zotero's Local API Authorization window (paired walk).
- [Open a PDF on Android](./open-pdf-on-android.md) covers sign-in, loading a paper's PDF from ZotLit Cloud and the message for a missing file (Android walk and journey).
