# Workspace packages export their TypeScript source

## Context

Every internal package (`packages/*`) built `dist/*.mjs` with tsdown, and its `exports` pointed at `dist`; `ui` and one other package also had a `development` condition that pointed at `src`. `typecheck`, `test` and `lint` depended on `^build` in Turbo. So a new worktree had to build every package before its first check, a type check of an app read a package's last build, and a missing export (`TS2305`) usually meant a stale `dist`. Four of the five lint tasks were uncached.

No internal package is published to npm. The apps `apps/obsidian`, `apps/reader`, `apps/zotero` and `apps/docs` bundle with Vite, and Node runs the repository scripts (the Fixture, the generators, the release, the lint plugins) as TypeScript by stripping its types.

## Decision

- **One resolution for every consumer.** Each package's `exports` entries are its committed or generated files (TypeScript source, mostly `src/**/*.ts`, and generated files, configuration and assets), with no export conditions. The vendored pdf.js build (`@zotlit/pdfjs`) is the exception: it exports its committed `dist` files with `types` and `default` conditions. tsc, Vite, Vitest, oxlint, knip and Node resolve the same file. This is Turborepo's Just-in-Time package.
- **Node can load all package source.** Relative and alias imports name their file (`./client.ts`); the `import/extensions` lint rule keeps it so. The base tsconfig sets `allowImportingTsExtensions`, `erasableSyntaxOnly` and `noEmit`. Package-internal aliases are `#` subpath imports in `package.json#imports`, never TypeScript `paths`, because a consumer type-checks the package source under its own tsconfig. Source that Node reaches uses no bundler-only import (`?raw`).
- **Only the apps build.** A package keeps a script only for an artifact that is not TypeScript resolution, as a `generate` or `generate:*` Turbo task with declared `inputs` and `outputs` (item-query's `generate:schema`, db's `generate:contract`, pdf-reader's `generate`). The Search Tokenizer's `libraries` task gets its Tokenizer Build and declares `inputs` only.

## Consequences

- A fresh clone type-checks, lints and tests after `pnpm install` with no build task. A second gate run on an unchanged tree comes from the Turbo cache.
- An error in package source shows in each consumer's type check, under that consumer's `lib` and `types`. A consumer whose environment differs (the Zotero sandbox, the docs program with Cloudflare Workers types) adds the libs that the source needs, or the shared code keeps to the common subset.
- An app bundler now compiles package dependencies that tsdown used to bundle and tree-shake. Dependency glue code that reads its own URL can need a transform in the app's build: `wasmGlueUrls` rewrites `import.meta.url` in `@sqlite.org/sqlite-wasm` for the ZoteroReads web worker.

## Configuration inputs for source consumers

Register a new ZotLit-owned persisted format at version 1 with a top-level
decimal integer literal. Keep upstream schema pins and Fixture copies with
their owners. Zotero's minimum compatible version and CLI and
wire protocol versions follow compatibility or exchange contracts.
