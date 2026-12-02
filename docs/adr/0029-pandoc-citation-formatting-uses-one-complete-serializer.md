# Pandoc citation formatting uses one complete serializer

The `pandoc_cite` Liquid filter accepts the `zt.citations` array and produces Pandoc citation source. A matching Eta helper and the Liquid filter call one pure serializer in `@zotlit/templates`. The serializer covers every Citation Item property, including Citation Prefix, Citation Suffix, Locator Label, Locator, Suppress Author, and Pandoc-safe citation key encoding, so template output and ZotLit's other Pandoc source generation share one meaning.

The serializer owns the complete source form, including brackets. Its default mode produces a Citation Cluster. Its `prefer-author-in-text` mode produces an Author-in-text Citation when that form can preserve every Citation Item property, and falls back to a Citation Cluster when it cannot.

`prefer-author-in-text` inspects the first Citation Item with a citation key. A Citation Prefix or Suppress Author selects the Citation Cluster fallback. A Locator, Citation Suffix, and later Citation Items stay in the Author-in-text Citation's trailing brackets. An input with no keyed items produces an empty string.

Every Locator uses Pandoc's explicit braced form, such as `, {p. 3}`, so citeproc receives it as a Locator for every value. Citation keys use Pandoc's exact simple-or-braced token rules. A non-null key that Pandoc cannot represent raises a descriptive error.

The serializer validates its output by parsing it and comparing the Citation Item count, citation keys, modes, and Suppress Author values. A mismatch raises a descriptive error. ZotLit's source parser recognizes the Author-in-text Citation form emitted by the serializer, including its trailing Locator, Citation Suffix, and later Citation Items.

Citation Prefix and Citation Suffix retain their source whitespace and punctuation. A Citation Item with a null citation key is omitted, a non-null sentinel is serialized, and an input with no serializable items returns an empty string. Invalid input shapes raise a descriptive type error.

Liquid exposes `pandoc_cite`; Eta exposes `pandocCite(zt.citations)`. Embedded defaults use these engine forms. User-owned copies of earlier templates keep their existing loops and remain supported.

Citation formatting is a template-engine capability rather than a method on the `zt` data root. Both template engines delegate to one pure serializer in `@zotlit/templates`, giving Liquid and Eta byte-identical output; the Citation Template (which replaced the legacy `cite` and `cite2` templates) now also has its own generated `citation` contract root alongside `note`, `annotation`, and `filename`.

The Pandoc Citation Source Module lives under `@zotlit/templates` and exposes one formatter and one scanner. The formatter returns complete source text; the scanner returns the Citations and Citation Items found in source. Key encoding, source-form selection, parsing, and round-trip validation stay inside the Module.

All existing callers move directly to this Interface in the same change. The previous parsing and formatting exports in `citation-grammar.ts` and `citation-fragment.ts` are removed after their callers move. App-specific queries use the shared scanner directly, and Liquid and Eta keep only their required engine Adapters.

## Considered options

- **Reproduce the existing default loops**: preserves their output, but keeps Citation Prefix and Citation Suffix data-only and creates a weaker serializer beside ZotLit's complete Pandoc source builder.
- **Add citation formatting to the Template Contract**: gives the operation one `zt` surface, but couples this focused template-ergonomics change to the larger citation-root design.

The formatter omits items with null keys. Prefer author-in-text syntax only when it can preserve the first keyed item. The scanner returns source-ordered, half-open UTF-16 offsets for supported single-line citations. The scaling test batches scans, alternates size order, and compares minimum CPU times for inputs eight times apart. Its upper bound leaves room for overhead and distinguishes linear from quadratic growth.

Set the WASM Content-Type explicitly for streaming instantiation from
bytes or a Blob without a MIME type. Fetch bibliography data over the
Zotero HTTP service. A note whose own presentation property is empty
cannot export via a vault fallback. A refused first borrow of an unread
pack explains which plugin to install or update.
