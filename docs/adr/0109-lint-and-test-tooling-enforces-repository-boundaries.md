# Lint and test tooling enforces repository boundaries

## Formatting and build inputs

- Shared Oxlint configuration uses absolute plugin paths so a nested configuration can load them from its own directory. An override of `no-restricted-imports` supplies the complete list of applicable restrictions because it replaces the base entry.

## Shared TypeScript rules

- `useUniqueId` uses a module counter and is client-only. Server rendering and hydration count separately. Prerendered Workbench markup can obtain its container names through `useContainerName` instead.

## Pinned maintenance templates

Every upstream skill copy that `skills-lock.json` records by hash — including Diagnosing Bugs, Wizard, and Skill Creator — stays identical to its recorded upstream blob. Keep the pinned copies reproducible when auditing local comments. Make changes to a working copy of a template when using it, and take fixes to pinned upstream skills through a source update rather than a local patch (rejected: a local patch invalidates the lock hash and drifts from the pinned source).

## Repository entry points and exclusions

Each exception in `knip.config.ts` has its reason in this paragraph. An internal reference suffices to keep the symbol. The plugin source exports map does not make every export a consumer, so check entry exports in those workspaces. Mark embedded workers, Effect entry wrappers, the standalone docs walk and clip programs, and the pdf-reader stylesheets that `build/build-css.ts` reads from disk as entry points because their consumers load them dynamically or through build configuration. The copied shadcn components retain their full APIs. The excerpt renderer's host stubs stand in for modules aliased by browser trials. The test wrapper mirrors the upstream Effect Vitest exports, and generated message facades expose the full catalog. Disable automatic loading of the Zotero Vite serve config and the database Drizzle config because each needs a machine-local environment file.
