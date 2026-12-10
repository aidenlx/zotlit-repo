# The Literature Note Template is one document per Profile

ZotLit v2.1 stored a Literature Note's template as two files — `note` (whole body on create and overwrite) and `content` (the Managed Region body on update) — plus a `filename` slot file and a settings-held frontmatter field list. Adopting Literature Note Profiles meant each Profile carries its own template set, a per-Profile file pair would multiply fragment files, and a one-time format migration was accepted (aidenlx/zotlit#841 grilling). We decided the Literature Note Template is **one template document per Literature Note Profile**: manifest frontmatter (the Profile ID, label, bindings, and filename rule; see [ADR 0031](0031-a-literature-note-profile-is-its-document.md)) plus a note body containing the optional Managed Block.

## The Managed Block

`{% managed %} … {% endmanaged %}`, supported in both Liquid and Eta. It is a **self-contained sub-template**: it renders in isolation, and variables assigned outside the block are not visible inside it, so an update-time render is identical to a create-time render — the property that makes managed updates correct. On create it renders in place within the body; on update it alone re-renders to refill the note's `%%zt-managed%%` Managed Region. The note-side format does not change. Zero blocks is a permitted degenerate form — a static body whose updates touch frontmatter only, reported by a named notice. Two or more blocks fail validation: the render refuses with a diagnostic that names the duplicate.

## Considered options

- **Presentation-only unification over the two-file pair** (this ADR's earlier edition): correct under the zero-migration constraint, but under Profiles it multiplies fragment files per Profile and leaves the frontmatter field list outside the shareable artifact.
- **Per-Profile folders of the existing slot files**: answers the fragment complaint by grouping instead of merging, and keeps two authoring objects per Profile forever.

## Consequences

- Note-side coupling stays minimal: `zotero-key`, the Profile stamp, and the `%%zt-managed%%` markers are the whole contract between a note and this format.
