# Obsidian views read Effect services through view atoms

An Obsidian view reads the plugin's Effect services through Effect Atom (`effect/reactivity`): atoms in one view registry, seeded with the service context, which the view and its React tree read and write. A view keeps its own state in a per-leaf model of writable atoms changed by pure transitions, runs its gestures as commands, and saves the workspace layout from a registry subscription. This replaces per-view Zustand stores and Plain adapters ([#1710](https://github.com/aidenlx/zotlit/issues/1710), [#1812](https://github.com/aidenlx/zotlit/pull/1812)).

## Considered Options

- **zustand stores fed by `bridge.subscribe`** (rejected): what the views did. Each view wires its own subscriptions, generation counters and late-result guards, and a read cannot be interrupted when its leaf closes.
- **jotai over the bridge** (rejected): derived state and per-leaf atoms, but every Effect still crosses the bridge as a Promise, so interruption and the services' Streams stop at the seam.
- **Effect Atom over the service context** (chosen): an atom runs an Effect or a Stream with the services in scope, a dependency change interrupts the old run, a node no leaf reads stops its work, and one service Stream serves every leaf.

## Pitfalls

Each of these broke the first migrations.

- **Scheduler.** `makeViewRegistry` and `makeAtomRegistry` (`packages/plugin-kernel/src/atom-registry.ts`) make the plugin's registries and schedule their atom work with `scheduleBrowserTask` (`packages/plugin-kernel/src/browser-scheduler.ts`). `zotlit-services/atom-registry-make` refuses `AtomRegistry.make`, `AtomRegistry.layer` and `AtomRegistry.layerOptions` in every other file of the repository, apart from the reader core's one registry (`packages/pdf-reader/src/core/state/atoms.ts`), which schedules with the reader's own `scheduleBrowserTask`. Plugin code provides a registry through `ViewRegistryProvider` or `LocalRegistryProvider` (`packages/obsidian-kit/src/view-atoms.ts`), which pass `scheduleBrowserTask`. `no-restricted-imports` refuses `RegistryProvider`, which makes its registry with React's scheduler, in the other files of the plugin packages and of `packages/pdf-reader/src/obsidian/`. React's `scheduleTask` from `@effect/atom-react`, and Effect's own default, pick `setImmediate` in Electron and can starve the renderer.
- **Commands run while held.** A `viewRuntime.fn` command runs only while its atom is mounted: the view holds it with `registry.mount` and calls it with `registry.set`. A command one leaf owns is made per leaf; a shared command started from a second leaf interrupts the first leaf's run.
- **Concurrent commands.** A new run of a `viewRuntime.fn` command interrupts the last one. Give a command `{ concurrent: true }` when several callers run it at the same time, such as two React copies of one pane or one call per row, and keep latest-wins where a new request replaces the old one. A test of a concurrent command runs two calls at once.
- **Family keys.** `Atom.family` hashes an object key by structure. Key a family by a string, such as a file's path, and resolve the object inside the atom: a `TFile` links to its folder and back, and hashing it overflows the stack. `zotlit-services/family-key` checks each key type that it can read.
- **Subscriptions build nothing.** `registry.subscribe` leaves a new node unbuilt, so a listener on a derived atom that nothing else reads never hears its source change. Pass `{ immediate: true }` when the listener can run at once, or read the atom with `registry.get` before the subscription.
- **Writable atoms live while held.** An unmounted writable atom drops its state. A view holds its model from the constructor, because Obsidian calls `setState` before `onOpen`, and again with `??=` in `onOpen` after a close.
- **Failure before the previous value.** `AsyncResult.value` returns the previous success from a Failure. Check `AsyncResult.isFailure` first when a failed read must show.
- **Interruptible reads.** `Effect.tryPromise` interrupts its Promise only when the try function takes the `signal` parameter. A test fake that ignores the signal holds a shared permit after its leaf closes.
- **Stream atoms.** A Stream atom's error type includes `NoSuchElementError`, and its result stays `waiting` until the Stream ends. `Stream.scan` takes its initial value as a function.
- **Test timing.** A test waits on a completion signal: a model's `loaded` result no longer `waiting`, the previews out of `loading`, a fake's `cancelled` list. Counted `yieldToMain` turns break when the scheduler changes.
- **Service methods.** Each method of a view service's tag is `Effect.fn("<Tag>.<method>")`, as for every Effect service.
- **Test registries.** A test makes its registry with `makeExplorerHost`, `makeCitedByHost` or `scopedViewRegistry`, or with `makeAtomRegistry` when no atom reads a service. A zero idle delay gets a 1 ms timeout resolution there, because a zero resolution makes every node timeout `NaN`. `scopedViewRegistry` disposes the registry with the test's scope, a failed assertion included.
- **Reading after release.** `registry.get` on a released atom builds its node again and keeps it alive. A test checks a closed leaf through what its close interrupted, not through its state.
- **Unread services.** A test host merges `layerUnreadViewServices` first, so its registry context holds every `ViewServices` tag; a service the test reads, merged after it, takes its place.

## Consequences

- A view's reads stop when its leaf closes, and one service Stream serves every leaf.
- `effect/reactivity` and `@effect/atom-react` are unstable APIs; `effecttsgo/unstable-api-usage` reports each use, and an Effect upgrade may change them.
- Code outside the view atoms, such as the platform layer, the popovers, and the PDF annotation binding, keeps `bridge.subscribe` as its seam to the services.

## Host test context

Keep the registry's seeded service context alive so a later view cannot fall back to an unseeded runtime. Retain unobserved nodes briefly to bridge the time between render and Preact's subscription after paint. Use a positive timer resolution so the registry can schedule expiry. Dispose the registry before the services it reads.
