# The shared base of the Obsidian plugin is three layered packages

## Context

`apps/obsidian` is being divided into packages, so that three plugins (desktop ZotLit, ZotLit Reader, ZotLit Mobile) can be thin hosts over one code base. A package cannot import the app, so the division starts at the bottom: `src/lib` (121 files), `src/components` (16 files) and the generated Message facade, which 385 imports read. 59 of the app's 66 units formed one folder-level dependency cycle, and most of them met in `lib`. Six `lib`/`components` files imported services by value, and eight imported service types. A mobile host has no Node and no Electron.

## Decision

- **Three layers, by what the host provides.** A layer imports only the layers below it.
  - `@zotlit/plugin-kernel`: code that imports no `obsidian`, `electron` or `node:*` (the Effect wrappers and helpers, the log, pure utilities, constants). It also holds the `effectEntry` Vite plugin (`@zotlit/plugin-kernel/vite`), because the wrappers it resolves to live there.
  - `@zotlit/obsidian-kit`: code over the `obsidian` API that loads on Obsidian Mobile (the capability tags, the shared components, view atoms and runners, notices, menus). It also holds the Obsidian test mock, the Vitest setup and a Vitest preset, which every package that tests Obsidian code reads.
  - `@zotlit/obsidian-desktop`: code that needs `node:*` or `electron` and that more than one unit uses. It is a package, not a folder of the app, because the desktop and Reader plugins both need it and a mobile host leaves it out.
- **The Message facade is `@zotlit/plugin-messages`.**
- **A file that one unit uses lives in that unit.**
- **No upward import.** A file that read a service moved to the unit that owns the concept, or was split so the shared part moved down. `ViewServiceRegistry` is an open interface in the kit; the app adds its services by declaration merging.
- **Lint holds the layers.** `pnpm review` covers the three package sources, because their code ships in the plugin.
- **Names.** "Kernel" and "kit" name no domain concept, so they do not collide with the Obsidian Plugin glossary. The packages use that glossary's vocabulary and have no glossary of their own.

## Considered options

- **One package for the kernel and the Obsidian layer.** Rejected: a mobile or worker consumer of the host-free code would load the `obsidian` module, and lint could not hold the host-free boundary.
- **The facade inside the kit.** Rejected: the kernel reads messages too, and it sits below the kit.
- **Desktop-only code stays in the app.** Rejected for the shared files: the Reader plugin needs them without the app.

## Consequences

- A file whose top level reads an Obsidian global (`activeWindow`, `activeDocument`, `createEl`) belongs in the kit, even when it imports no `obsidian` module.
- Every package that bundles plugin code passes its source folder to `effectEntry` as a scope; code outside the scopes gets the real `effect` package.

## Desktop helper boundaries

- `reflink.ts` uses the Node exclusive clone flags on Linux and invokes `cp -c -n` on macOS because the Node flags do not provide a dependable clone primitive there. On macOS, `cp -c -n` leaves an existing regular-file target intact but treats an existing directory target as a container and clones into it; `reflink` and `reflinkMac` therefore take `newTargetPath`, a target path that does not exist yet (both callers pass fresh unique paths: ZoteroReads makes a new temporary folder for each snapshot, and Attachment Import writes to a hidden `.<uuid>.zotlit-tmp` path). Rejected: an atomic guard (cloning into a staging folder beside the target and `link()`ing to refuse an occupied path with `EEXIST`, which adds folder create, hard link, and recursive remove to every macOS snapshot and requires Node 24.4+ `mkdtempDisposable` for a failure no caller can reach), and a non-atomic `lstat` check before `cp`. ([Issue 55](https://github.com/aidenlx/zotlit-repo/issues/55))

## Effect entry points and runtime ownership

- `runAndForget` logs a failed run with its cause at Error level under the `bridge` category; an interrupt-only cause, such as unload, stays silent. In Vite mode `test` (Vitest), the bridge also rejects the failure as an unhandled rejection, so a test that triggers it fails. Accepted limit: in production, a forgotten failure shows only in the developer console and the optional vault log file; a failure that the researcher must see belongs to the service or the caller, which shows a notice. Rejected: leaving the unhandled rejection in production (which bypasses the plugin's log sinks and `bridge` category), and logging alone under Vitest (which would let a consumer test pass while its forgotten Effect fails unless it asserts on logs). ([Issue 72](https://github.com/aidenlx/zotlit-repo/issues/72))
- `openScope().close()` runs through the kernel's `Effect.runPromise`, which supplies the runtime services: the plugin logger, the log level, the browser scheduler and the tracer setting. The view's captured context adds no logger, annotation, span or category, and a finalizer registered with `acquireRelease` or `addFinalizer` captures its own context, so a cleanup failure reaches the plugin log. Accepted limit: a capture logger that a test supplies to the caller gets no record of that failure, and `effect-scope.ts` keeps its lint exception for the default runner. Rejected: passing a close runner from each `openScope` caller (the view runner, the ZoteroReads lease, the item-lookup session, the worker bundle scanner and tests). The lease can close after unload through `FinalizationRegistry`, where a disposed bridge returns an interrupt Exit. ([Issue 74](https://github.com/aidenlx/zotlit-repo/issues/74))
