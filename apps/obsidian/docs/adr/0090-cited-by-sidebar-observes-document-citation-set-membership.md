# Cited By Sidebar observes Document Citation Set membership

The Cited By Sidebar follows the active Literature Note's Indexed Key and shows every Citation Occurrence in the vault that resolves to the same Item and is admitted by the Document Citation Set's Citation Syntax choices (Pandoc Citations, Wikilink Citations, and Annotation Citations). The Citation Index exposes one target observation (`observeCitedBy` / `citedBy`) that owns progressive coverage, citekey-resolution status, syntax-rule filtering, invalidation (including on source changes), grouping, and deterministic ordering; the sidebar owns context excerpts, search, collapse state, and navigation.

Each snapshot is derived from the Citation Index's per-note parsed records and in-memory key index, with wikilinks resolved through Obsidian's metadata cache, rather than a separate resolved-item reverse map. This keeps persistence and lifecycle rules inside the Citation Index module while allowing a private reverse map later without changing its interface.

## Considered Options

- **Observe every vault-wide Citation Occurrence independently of Document Citation Set source choices** (previous decision, dropped): originally chosen so inspection results would not change with source choices. In practice it left the Cited By Sidebar showing occurrences every other citation-aware surface excludes (such as wikilink citations while Wikilink Citations is off) and left open views stale when a source choice changed. Routing Cited By and per-document citation sets through one `admitted` gate keeps membership consistent across all citation-aware surfaces and refreshes open views immediately on source changes (commit `0180b5f81`).
- **A query plus generic change events**: would make each caller reproduce readiness and invalidation rules.
- **A maintained resolved-item reverse map**: adds lifecycle complexity before measured performance requires it.

## Consequences

- Wikilink Citations is off by default, so a Literature Note that only wikilinks cite shows no citing notes until the researcher turns that source on. `zotlit:cited-by` names the withheld syntax in `omittedSyntaxes` ([ADR 0027](0027-a-citation-answer-reports-what-its-syntax-rules-withheld.md)).
