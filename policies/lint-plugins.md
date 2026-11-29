# Lint plugins

A custom oxlint plugin (`packages/config/oxlint-plugin-*.ts`, `apps/*/scripts/oxlint-plugin-*.ts`) describes its behavior through its rule names, `meta.docs.description`, diagnostics, and tests. The description states what a rule rejects and the diagnostic names the fix.

A rule or check that reads an import resolves it (`resolveSource` in `packages/config/oxlint-ast.ts`, or the resolver of the tool it mirrors) and matches the resolved path; it reads a file with the parser of the file's build: Tailwind's `compile()` from `@tailwindcss/node` for a stylesheet, the oxc parser for TypeScript, JSON.parse or `jsonc-parser` for a config. A regex reads text whose format no parser owns: prose, commit messages, naming conventions.

Put non-obvious design decisions in an ADR. Keep judgement calls the rule cannot see in the relevant policy. Apply the [comment ratchet](comments.md) to the plugin and its configuration.
