# Comments

A change adds no comment. Put implementation intent in names, types, and tests. Put non-obvious design rationale in an architecture decision record (ADR) or the commit body. Put confirmed implementation defects in [GitHub Issues](../docs/agents/issue-tracker.md).

Name a new DOM test `*.dom.test.ts(x)`: the name gives it the `dom` project of the package's Vitest config, as in [`packages/obsidian-kit/vitest.config.ts`](../packages/obsidian-kit/vitest.config.ts).

## Required comments

A tool, a generator, or an obligation reads these comments. Keep each one with its whole text and its placement.

- **Tool directives.** `@vitest-environment`, `@internal`, Vite import directives, editor folding markers, and comments that make an intentionally empty block valid under `eslint/no-empty` (such as an empty catch, conditional, or callback body). Lint and TypeScript suppressions (`@ts-expect-error`, `@ts-ignore`, `oxlint-disable`, `eslint-disable`) survive only with their reason when the rule is faulty, pedantic, or style-only, or forced by an external dependency or platform we cannot reshape; never use them to silence correctness or safety checks.
- **JSDoc that feeds generators.** The [template contract extractor](../packages/db/scripts/contract/extract.ts) reads the descriptions, including untagged descriptions and descriptions on literal union members, and the `@example`, `@ztFilter`, and `@ztInert` tags of the `zt` declarations in `packages/db/src/lib/context/`. It also follows reachable types, such as Annotation kinds, collections, dates, Extra, and tags. Their JSDoc supplies the generated reference, contract, and JSON Schemas. When a change touches these sources, run `pnpm --filter @zotlit/db generate:contract`, then `pnpm --filter @zotlit/docs generate:template-data`, and verify that the output matches its earlier version. See [ADR 0015](../docs/adr/0015-template-contract-artifacts-generate-from-ts-types.md).
- **Generated comment strings.** The Zotero Types and Companion generators emit declaration descriptions and provenance headers. The Resource Pack container stores its index, Pack Entries, and licence notices in generated comments. A comment in a generator string is part of its output: compare the generated files byte for byte and keep the output expectations in tests.
- **Fixtures.** Comments that a test fixture requires.
- **Lint config reasons.** A lint config that turns a rule off or excludes a path says why in a comment beside it.
- **Licence notices and upstream copies.** Licence headers and the comments of an exact upstream copy. Change a generated file or a pinned upstream copy through its source.
- **Walkthrough markers.** The docs walkthroughs' `OUTLINE-MISMATCH` markers stay with their assertions or capture steps, as the walkthrough authoring contract requires.

## Run the pass

Run [`/no-comments`](../.agents/skills/no-comments/SKILL.md) to remove the comments in a diff or a set of files. Its scope defaults to the diff against `main`. The pass spawns the [`comment-sicko`](../.claude/agents/comment-sicko.md) agent, which deletes comments and flags the code to reshape, and the lead fixes the accepted findings.

To locate comments, run `pnpm comments inventory`. It prints one JSON line per comment, with its file, line range, and text, for JavaScript, TypeScript, CSS, YAML, JSON, JSONC, and JSONL. The parser tells comments apart from strings and YAML block scalars. `pnpm comments count` prints the totals of comments, comment-only lines, and mixed code and comment lines. The [locator source](../packages/config/no-comments.ts) lists the generated and upstream paths it skips. Read embedded scripts and other formats with the syntax rules of their language.
