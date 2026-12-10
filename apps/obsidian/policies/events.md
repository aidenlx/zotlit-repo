# Events

The reviewer checks:

- **State or event.** What consumers watch is a `SubscriptionRef`, exposed with `SubscriptionRef.changes`, which replays the current value and ends when the service shuts the ref's `pubsub` down in its finalizer (or, for a terminal state, with `Stream.takeUntil`). A discrete occurrence is a `PubSub` Stream. A condition a late subscriber must still see (stopped, failed, backfilled) is state.
- **Joining sources.** A layer that keeps one ordered intake across sources forwards the tag's events into that intake with `forkEach(tag.changes, intake.callback("<name>"))`. `forkEach` hands an event to an idle consumer inside Obsidian's callback, so the event enters the intake before Obsidian's next callback, and the order across sources stays.
- **Subscribing from plain code.** A view or a command subscribes through `bridge.subscribe(stream, callback)` when it holds the plugin runtime's bridge, or `subscribe(runtime, stream, callback)` from `packages/plugin-kernel/src/effect-stream.ts` when it holds a runtime, never a hand-written `runFork(Stream.runForEach(…))`. An Effect consumer reads the Stream from the service's tag inside its layer scope.

## Capability tags

A capability tag holds the members of one Obsidian object that ZotLit uses (`MetadataCache`, `FileManager`, `Vault`, `Workspace`, `DeviceStorage`). `packages/obsidian-kit/src/obsidian-metadata-cache.ts` is the model:

- **Expected outcomes.** An outcome a caller handles, such as `FileExists`, is its own tagged error in the member's type (`create: (path, data) => Effect<TFile, FileExists | VaultError>`), and the caller handles it with `Effect.catchTag`. The tag decides it from Obsidian's state before the call: the vault cache (`getFileByPath`, `getAbstractFileByPath`, `getAbstractFileByPathInsensitive`) and the type of the cached file (`TFile`, `TFolder`). `VaultError` is every other rejection; it keeps Obsidian's `message` and `cause`, with no classification. A new outcome is one tagged error and one decision in the tag, added only when a caller uses it. No fallback covers a cache that lags the disk: if Obsidian still throws after the check, it is a `VaultError`. Nothing tests Obsidian's `code`, or an error's message that arrives as a parameter or through `String(error)`.
- **Callback hooks.** An Obsidian event whose listener must act before Obsidian goes on, such as a menu that Obsidian shows as soon as its listeners return, is a method that takes a handler returning an `Effect` (`Workspace.onFileMenu`). The handler must not suspend.
