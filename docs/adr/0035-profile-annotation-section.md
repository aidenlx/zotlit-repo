# A final Annotation Section supplies each Profile's annotation source

The accepted [#940 contract](https://github.com/aidenlx/zotlit/issues/940)
keeps one Profile document in a fixed order: YAML manifest, note source,
and Annotation Section. The exact unindented standalone line
`--- zotlit:annotation ---` starts the required section, which continues
to EOF and can be empty. Both sources use the Profile's language. This
makes the annotation definition distinct from the Managed Block, whose
position controls output in the note.

The fixed
layout avoids a general multipart format and engine-aware boundary rules,
at the cost of reserving one exact document header everywhere in the source.

## Considered options

- **A designated global partial for the annotation template** (rejected): a section scoped to the Profile document travels inside the Pack and keeps the flat partial namespace ruling intact.
- **An optional section, with an absent one meaning the embedded default** (rejected): an absent Managed Block has visible meaning (a static body), while an absent annotation section would silently substitute hidden content.

## Annotation template data

Render Copy Citation through the same page-pinned citation path as `zt.citation`, from one Annotation Sources read. It never imports an Attachment. For annotation insertion, use the captured card and read its parent because a card from the Local API can arrive before Zotero writes its row to SQLite. Require the destination to remain valid through preparation, and render only after the image outcome is durable. Cite the passage with its Durable Annotation Link so the inserted note does not depend on the current machine's file path.
