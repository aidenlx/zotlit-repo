# Comments

A change adds no comment. Put implementation intent in names, types, and tests. Put non-obvious design rationale in an architecture decision record (ADR) or the commit body. Put confirmed implementation defects in GitHub Issues.

## Required comments

A tool, a generator, or an obligation reads these comments. Keep each one with its whole text and its placement.

- **Tool directives.** `@vitest-environment`, `@internal`, Vite import directives, editor folding markers, and comments that make an intentionally empty block valid under `eslint/no-empty` (such as an empty catch, conditional, or callback body). Lint and TypeScript suppressions (`@ts-expect-error`, `@ts-ignore`, `oxlint-disable`, `eslint-disable`) survive only with their reason when the rule is faulty, pedantic, or style-only, or forced by an external dependency or platform we cannot reshape; never use them to silence correctness or safety checks.
- **JSDoc that feeds generators.** The [template contract extractor](../packages/db/scripts/contract/extract.ts) reads the descriptions, including untagged descriptions and descriptions on literal union members, and the `@example`, `@ztFilter`, and `@ztInert` tags of the `zt` declarations in `packages/db/src/lib/context/`. It also follows reachable types, such as Annotation kinds, collections, dates, Extra, and tags. Their JSDoc supplies the generated reference, contract, and JSON Schemas.
- **Generated comment strings.** The Zotero Types and Companion generators emit declaration descriptions and provenance headers. The Resource Pack container stores its index, Pack Entries, and licence notices in generated comments. A comment in a generator string is part of its output: compare the generated files byte for byte and keep the output expectations in tests.
- **Fixtures.** Comments that a test fixture requires.
- **Lint config reasons.** A lint config that turns a rule off or excludes a path says why in a comment beside it.
- **Licence notices and upstream copies.** Licence headers and the comments of an exact upstream copy. Change a generated file or a pinned upstream copy through its source.
- **Walkthrough markers.** The docs walkthroughs' `OUTLINE-MISMATCH` markers stay with their assertions or capture steps, as the walkthrough authoring contract requires.
