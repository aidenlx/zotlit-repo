# The Literature Note Template is one document per Profile

ZotLit v2.1 stored a Literature Note's template as two files — `note` (whole body on create and overwrite) and `content` (the Managed Region body on update) — plus a `filename` slot file and a settings-held frontmatter field list. Adopting Literature Note Profiles meant each Profile carries its own template set, a per-Profile file pair would multiply fragment files, and a one-time format migration was accepted (aidenlx/zotlit#841 grilling). We decided the Literature Note Template is **one template document per Literature Note Profile**: manifest frontmatter (the Profile ID, label, bindings, and filename rule; see [ADR 0031](0031-a-literature-note-profile-is-its-document.md)) plus a note body containing the optional Managed Block.

## The Managed Block

`{% managed %} … {% endmanaged %}`, supported in both Liquid and Eta. It is a **self-contained sub-template**: it renders in isolation, and variables assigned outside the block are not visible inside it, so an update-time render is identical to a create-time render — the property that makes managed updates correct. On create it renders in place within the body; on update it alone re-renders to refill the note's `%%zt-managed%%` Managed Region. The note-side format does not change. Zero blocks is a permitted degenerate form — a static body whose updates touch frontmatter only, reported by a named notice. Two or more blocks fail validation: the render refuses with a diagnostic that names the duplicate.

## Shape rulings

- The body may `{% render %}` shared partials by name. Partials are vault-global `zotlit-partial.<name>.md` files — one flat namespace, no per-Profile partial resolution ([ADR 0055](0055-the-citation-template-is-one-document-and-partials-are-files.md)). A Profile document is discovered in place rather than installed ([ADR 0031](0031-a-literature-note-profile-is-its-document.md)); a Profile bundles its transitive partials in its manifest only when distributed as a single copy-pasteable file.
- Citations move to their own Citation Template document ([ADR 0055](0055-the-citation-template-is-one-document-and-partials-are-files.md)). The `filename` slot retires into the manifest.
- One rendering language per document; Eta stays behind the JavaScript Templates gate.
- The old format keeps working as the legacy default Profile until a prompted one-shot converter migrates it. The converter's output must render byte-identically for the same item, verified in memory by the Workbench before any write; converted files go to Obsidian's recoverable trash.

## Considered options

- **Presentation-only unification over the two-file pair** (this ADR's earlier edition): correct under the zero-migration constraint, but under Profiles it multiplies fragment files per Profile and leaves the frontmatter field list outside the shareable artifact.
- **Per-Profile folders of the existing slot files**: answers the fragment complaint by grouping instead of merging, and keeps two authoring objects per Profile forever.

## Consequences

- The frontmatter field spec moves into the document's manifest; its JSON-e expression design is recorded in [ADR 0052](0052-managed-frontmatter-uses-json-e.md).
- Note-side coupling stays minimal: `zotero-key`, the Profile stamp, and the `%%zt-managed%%` markers are the whole contract between a note and this format.

## Verification during conversion and editing

Compare the legacy and synthesized output before persisting a converted Profile. Carry legacy field expressions across without rewriting them. Keep an indented legacy insertion inline so a line-owning tag does not remove the author's whitespace.

Offer the migration from the Welcome View when any legacy file remains, including a Citation Template slot or a bare partial. Verify each fold before writing. Keep the Eta source of a mixed-language citation pair. If creating the new documents fails, roll back only documents created in that pass and preserve the legacy files. After the documents are active, record legacy files that resisted trash so the researcher can retry cleanup.

Unload stops the waiting caller, while conversion finishes the writes, cleanup, and final settings flush. Test late vault inventory without create events because Obsidian can populate the initial files that way.

Compile the body, Managed Block, annotation section, and filename before save. Compilation validates source without evaluation. Its intended contract preserves the registry. [Registry collision follow-up](https://github.com/aidenlx/zotlit-repo/issues/79)

## Template context assembly

Keep Zotero's canonical field names alongside CSL-inspired aliases.

A generated relative note path drops suffix markers for its first candidate. Only retry a collision when the template supplied a suffix marker, and fill it with a fresh alphanumeric ID. A flat filename sanitizes a slash as part of one segment instead of creating a folder. Surface a localized failure if sanitizing leaves no usable name.
