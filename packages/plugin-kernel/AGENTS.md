# @zotlit/plugin-kernel

The host-free base of the Obsidian plugin: code that imports no `obsidian`, `electron` or `node:*`. It holds the Effect wrappers and helpers (`effect*.ts`, the log, bridge, stream, scope and clock helpers), the browser scheduler, pure utilities and the shared constants. Every ZotLit Obsidian plugin (desktop, Reader, Mobile) runs it. `src/worker/` is the Worker zone: the clock, log category, log port and in-process RPC helpers, the Resource Release URL (`release-url.ts`), which the ZoteroReads Worker also runs and which use no DOM name, the citation fragment parser (`citation-fragment.ts`), which the citation parse Worker runs, and `fills.ts`: `missingFloorApis` lists the post-floor APIs (#292) that a scope lacks, by feature detection, and `fillMissing` installs a no-op `Error.captureStackTrace` where it is missing (as on Safari before 17.2) and calls the root's `floor` loader only where an API is missing. A Worker root and the renderer entry call it before they load the rest. `floor-piece.ts` is the entry of that piece: core-js `actual` modules, `temporal-polyfill/global` and `urlpattern-polyfill`, which install each API only where it is missing; an app builds it as a text of its own. Add an API to the lists of `fills.ts` and its module to `floor-piece.ts` together.

## Boundary

The package is the host-free zone (`zotlit.layer` in `package.json`) and `src/worker/` is the Worker zone ([ADR 0117](../../docs/adr/0117-runtime-zones-are-checked-by-the-module-graph.md)). A new file goes in `src/worker/` when a Worker runs it, and at the top of `src/` otherwise. The package imports nothing of `@zotlit/obsidian-kit`, `@zotlit/obsidian-desktop` or the app. Code that needs the Obsidian API goes to `@zotlit/obsidian-kit`. Take a host capability as a value or a service tag.

## Machines

`src/worker/machine/` is the machine module: `Machine` (a name, an initial state and one pure `transition` that returns `Option`), the runner `run` with `send`, `changes` and the `Refused` answer, and the test helpers `replay` and `fromTrace`. Each modelled flow of the plugin is one machine on it: `Data.TaggedEnum` states and events with the model's names, run by the Effect service of the flow, which runs the effects and only feeds events. ZotLit Cloud keeps the same files, so the module imports only `effect` and its own files, and a change to it goes to both repositories.

## Effect entry

`scripts/effect-entry.ts` (`@zotlit/plugin-kernel/vite`) is the `effectEntry` Vite plugin: for plugin code, it resolves `effect`, `effect/Effect` and `@effect/vitest` to the wrappers in `src/`. A consumer passes the source folders it scopes (`scopes`); code outside them gets the real package.

## Tests

From this package directory, `pnpm exec vitest run src/<file>.test.ts` runs one file. Build constants (`__DOCS_SITE_URL__` and the feature flags) are declared in `src/typings/build-env.d.ts` and defined in `vitest.config.ts`; the app's Vite config defines them for the bundle.
