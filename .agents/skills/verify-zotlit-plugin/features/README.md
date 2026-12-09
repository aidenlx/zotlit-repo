# ZotLit plugin verification map

This folder is the maintained source for verifying the user-facing behaviour of the ZotLit Obsidian plugin. Read the index, then use the matching feature file as the recipe.

## Baseline preconditions

- A walk session is open: `mise run walk start` printed `Walk session ready`, and the Doctor checks of [SKILL.md](../SKILL.md) pass.
- The vault is the Fixture vault `e2e-fixture-vault-worktree` with the Fixture Zotero library.
- Each session starts from a new vault. A recipe that changes settings or files needs no restore inside the same session, unless a later recipe in that session depends on the old value.

## Driving conventions

- Run every action as `mise run walk <action>` from the worktree root.
- Locate by role and accessible name from `look`. Use `data-*` hooks only for controls without a name.
- Treat every command as literal. Keep quoted names unchanged.
- Use `eval` for setup and for reading proof, not for the step under test.

## Proof and skip reporting

- Capture the user action and the resulting state: the step screenshot, plus a read-only second view of the stored value.
- Record the feature file and the entry point with each piece of evidence.
- Report an unreachable path with the command you ran and the unmet precondition. Do not report an entry point as verified through a different path.

## Feature entry contract

Each feature file has an H1 title, one paragraph, then four H2 sections in this order: `Sub-features`, `How to get to it (user POV)`, `Driving it with mise run walk`, `Gotchas`.

## Features

- [Welcome banner](./welcome-banner.md) covers the setup steps, Show steps and Hide steps, the saved choice and dismissal.
- [Library search and item details](./library-search.md) covers searching the library and opening a paper's details.
- [Write a literature note](./write-literature-note.md) covers creating a literature note from the Library View with a profile.
- [Insert a citation](./insert-citation.md) covers inserting a Markdown citation into a note.
