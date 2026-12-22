# Upstream copies are committed files

The repository vendored the Zotero schema and the type definitions of Zotero's pdf.js fork as git submodules. A plain clone then failed typecheck, each worktree cloned them again, a worktree removal needed a deinit, and CI and the docs deploy needed extra checkouts. Upstream copies are now committed files with a `provenance.json` that records the repository, the commit and the copied paths, and `packages/scripts/scripts/vendor-upstream.ts` refreshes them as a reviewed diff.

## Considered Options

- **Override `pdfjs-dist` with an upstream tarball**: pnpm accepts that source only for a direct dependency. For the transitive dependency of `zotero-types`, `blockExoticSubdeps` refuses it.
- **Move the pdf.js types to a path that the scanner ignores**: no ignore pattern of the community directory scanner fits a type package, and `.d.mts` names break the relative imports of the files.

## Consequences

- The former PDF.js type workspace tsconfig covers `types/`, because the scanner lints the whole repository with type information and reports an error for each declaration file outside a TypeScript project.
- A copied file keeps the path that it has in its source, unless the `renames` field gives it another path. The check and the drift step treat it the same in both cases.
- A copy from a ZotLit repository follows the `next` branch of its source. A pull request that changes a copied file lands in its source alone, and each target repository brings the waiting changes in one refresh pull request. The drift step of `vendor-upstream.ts --check` passes with a notice while the oldest source change that a copy lacks is younger than 72 hours, and fails after that. The `skipDrift` field of a source turns this step off: a stable line sets it, and so do the copies of lint and repository tooling in the other ZotLit repositories.

The Companion now owns its consumed host type subset in `packages/zotero-types/src/typings/README.md`; the external sandbox dependency and its PDF.js declaration copy have been removed.
