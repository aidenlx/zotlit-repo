# Upstream copies are committed files

The repository vendored the Zotero schema and the type definitions of Zotero's pdf.js fork as git submodules. A plain clone then failed typecheck, each worktree cloned them again, a worktree removal needed a deinit, and CI and the docs deploy needed extra checkouts. Upstream copies are now committed files with a `provenance.json` that records the repository, the commit and the copied paths, and `packages/scripts/scripts/vendor-upstream.ts` refreshes them as a reviewed diff.

## Considered Options

- **Override `pdfjs-dist` with an upstream tarball**: pnpm accepts that source only for a direct dependency. For the transitive dependency of `zotero-types`, `blockExoticSubdeps` refuses it.
- **Move the pdf.js types to a path that the scanner ignores**: no ignore pattern of the community directory scanner fits a type package, and `.d.mts` names break the relative imports of the files.

## Consequences

- `packages/pdfjs-dist/tsconfig.json` covers `types/`, because the scanner lints the whole repository with type information and reports an error for each declaration file outside a TypeScript project.
- A copy from a ZotLit repository follows the `next` branch of its source, and a stable line skips the drift step of `vendor-upstream.ts --check` with the `skipDrift` field of the source. A pull request that changes a copied file lands in its source alone. The drift step passes with a notice while the oldest source change that a copy lacks is younger than 72 hours, and fails after that; each target repository brings all the waiting changes in one refresh pull request.
