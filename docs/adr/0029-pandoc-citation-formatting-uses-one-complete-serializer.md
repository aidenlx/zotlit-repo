# Pandoc citation formatting uses one complete serializer

The `pandoc_cite` Liquid filter accepts the `zt.citations` array and produces Pandoc citation source. A matching Eta helper and the Liquid filter call one pure serializer in `@zotlit/templates`. The serializer covers every Citation Item property, including Citation Prefix, Citation Suffix, Locator Label, Locator, Suppress Author, and Pandoc-safe citation key encoding, so template output and ZotLit's other Pandoc source generation share one meaning.

Liquid exposes `pandoc_cite`; Eta exposes `pandocCite(zt.citations)`. Embedded defaults use these engine forms. User-owned copies of earlier templates keep their existing loops and remain supported.

Citation formatting is a template-engine capability rather than a method on the `zt` data root. Both template engines delegate to one pure serializer in `@zotlit/templates`, giving Liquid and Eta byte-identical output; the Citation Template (which replaced the legacy `cite` and `cite2` templates) now also has its own generated `citation` contract root alongside `note`, `annotation`, and `filename`.

## Considered options

- **Reproduce the existing default loops**: preserves their output, but keeps Citation Prefix and Citation Suffix data-only and creates a weaker serializer beside ZotLit's complete Pandoc source builder.
- **Add citation formatting to the Template Contract**: gives the operation one `zt` surface, but couples this focused template-ergonomics change to the larger citation-root design.
