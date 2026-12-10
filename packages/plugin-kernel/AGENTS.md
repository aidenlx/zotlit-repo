# @zotlit/plugin-kernel

A Worker root and the renderer entry call `fillMissing` before they load the rest. Add an API to the lists of `fills.ts` and its module to `floor-piece.ts` together.

## Machines

`src/worker/machine/` is the machine module: `Machine` (a name, an initial state and one pure `transition` that returns `Option`), the runner `run` with `send`, `changes` and the `Refused` answer, and the test helpers `replay` and `fromTrace`. Each modelled flow of the plugin is one machine on it: `Data.TaggedEnum` states and events with the model's names, run by the Effect service of the flow, which runs the effects and only feeds events. ZotLit Cloud keeps the same files, so the module imports only `effect` and its own files, and a change to it goes to both repositories.

## Effect entry

`scripts/effect-entry.ts` (`@zotlit/plugin-kernel/vite`) is the `effectEntry` Vite plugin: for plugin code, it resolves `effect`, `effect/Effect` and `@effect/vitest` to the wrappers in `src/`. A consumer passes the source folders it scopes (`scopes`); code outside them gets the real package.

## Tests

Build constants (`__DOCS_SITE_URL__` and the feature flags) are declared in `src/typings/build-env.d.ts` and defined in `vitest.config.ts`; the app's Vite config defines them for the bundle.
