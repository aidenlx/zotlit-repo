# Imported notes are mirrors, not literature notes

When ZotLit imports a Zotero Child Note, the vault file is an Imported Note: a managed mirror identified by `zotero-note-key` in frontmatter, not a Literature Note, which `zotero-key` identifies. We rejected one `zotero-key` with a discriminator for both kinds, because the two kinds have different update contracts (a Literature Note keeps the user's body, [ADR 0079](0079-the-literature-note-body-is-the-users-and-rendering-has-no-side-effects.md); a re-import overwrites an Imported Note whole), different Zotero sources and template data, and every lookup of "the Literature Note of this Item" would have to filter out Imported Notes.

## Consequences

- The Note Index keeps two identity paths, and protocol actions must know which kind of note they target.
- `zt.notes` in the Literature Note template context is link-only, because an Imported Note is a separate file.
- Import and re-import are explicit. Rendering a Literature Note never imports a Child Note ([ADR 0079](0079-the-literature-note-body-is-the-users-and-rendering-has-no-side-effects.md)).
- An import writes the finished mirror and the copies that it links in one uninterruptible step, so an interruption alone cannot leave links to copies that were not written.
