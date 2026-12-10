# @zotlit/plugin-kernel

`src/worker/` is the Worker zone: the clock, log category, log port and in-process RPC helpers, the Resource Release URL (`release-url.ts`), which the ZoteroReads Worker also runs and which use no DOM name, the citation fragment parser (`citation-fragment.ts`), which the citation parse Worker runs, the raw-deflate decoder of the embedded scripts (`embedded-text.ts`), and `fills.ts`: a `Floor` value gives the post-floor APIs (#292) of a plugin under the module that fills each, and the build makes the floor piece from it; `missingFloorApis` lists those that a scope lacks, by feature detection, and `fillMissing` installs a no-op `Error.captureStackTrace` where it is missing (as on Safari before 17.2) and calls the root's `floor` loader only where an API is missing. ZotLit's Floor is `ZOTLIT_FLOOR` (`zotlit-floor.ts`). The build cannot see a prototype method of the table, such as `set.union(other)` or an iterator helper, in a Web Worker root with no `fill`: give the root `fill` before its code calls one.

## Boundary

Code that needs the Obsidian API goes to `@zotlit/obsidian-kit`. Take a host capability as a value or a service tag.

## Machines

`src/worker/machine/` is the machine module: `Machine` (a name, an initial state and one pure `transition` that returns `Option`), the runner `run` with `send`, `changes` and the `Refused` answer, and the test helpers `replay` and `fromTrace`. Each modelled flow of the plugin is one machine on it: `Data.TaggedEnum` states and events with the model's names, run by the Effect service of the flow, which runs the effects and only feeds events. ZotLit Cloud keeps the same files, so the module imports only `effect` and its own files, and a change to it goes to both repositories.

## Effect entry

`scripts/effect-entry.ts` (`@zotlit/plugin-kernel/vite`) is the `effectEntry` Vite plugin: for plugin code, it resolves `effect`, `effect/Effect` and `@effect/vitest` to the wrappers in `src/`. A consumer passes the source folders it scopes (`scopes`); code outside them gets the real package. Plugin modules import Effect through its public specifiers. The files of the `NATIVE` list get the upstream modules, so that the resolution does not recurse. A bundle can compile with the redirect missing, so `effectEntryCheck` looks for the wrapper in each built entry, and keeps the renderer logger out of a Worker.

## Tests

Build constants (`__DOCS_SITE_URL__` and the feature flags) are declared in `src/typings/build-env.d.ts` and defined in `vitest.config.ts`; the app's Vite config defines them for the bundle.
