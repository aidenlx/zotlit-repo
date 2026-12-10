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
- **Lint holds the layers.** The kernel and the kit refuse Node built-in modules through the runtime zones (`zotlit-runtime/no-node-builtin` in `oxlint.base.ts`, with the zones in `runtime-zones.ts`); the desktop layer turns that rule off. The app's custom lint plugins moved to `@zotlit/config`, and one preset (`oxlint-plugin-code.ts`) gives the app and the three packages the same plugin rules. `pnpm review` covers the three package sources, because their code ships in the plugin.
- **Names.** "Kernel" and "kit" name no domain concept, so they do not collide with the Obsidian Plugin glossary. The packages use that glossary's vocabulary and have no glossary of their own.

## Considered options

- **One package for the kernel and the Obsidian layer.** Rejected: a mobile or worker consumer of the host-free code would load the `obsidian` module, and lint could not hold the host-free boundary.
- **The facade inside the kit.** Rejected: the kernel reads messages too, and it sits below the kit.
- **Desktop-only code stays in the app.** Rejected for the shared files: the Reader plugin needs them without the app.

## Consequences

- The folder-level cycle drops from 59 units to 51. `lib` and `components` leave it, and six services that only met it through `lib` leave it too.
- A file whose top level reads an Obsidian global (`activeWindow`, `activeDocument`, `createEl`) belongs in the kit, even when it imports no `obsidian` module.
- Every package that bundles plugin code passes its source folder to `effectEntry` as a scope; code outside the scopes gets the real `effect` package.

## Desktop helper boundaries

- `packages/obsidian-desktop/src/markdown-link.ts` uses a path-only object on the `TFile` prototype to generate Markdown links to attachments before the vault indexes them. The helper fills in the path, name, base name, and extension. The object is only for link generation. An external target instead uses an absolute file URL with optional alias and subpath overrides.
- `reflink.ts` uses the Node exclusive clone flags on Linux and invokes `cp -c -n` on macOS because the Node flags do not provide a dependable clone primitive there. On macOS, `cp -c -n` leaves an existing regular-file target intact but treats an existing directory target as a container and clones into it; `reflink` and `reflinkMac` therefore take `newTargetPath`, a target path that does not exist yet (both callers pass fresh unique paths: ZoteroReads makes a new temporary folder for each snapshot, and Attachment Import writes to a hidden `.<uuid>.zotlit-tmp` path). The process gives the helper an exit code and stderr; the helper recognizes the `clonefile failed` text to allow the caller to choose a fallback, and other errors propagate. Rejected: an atomic guard (cloning into a staging folder beside the target and `link()`ing to refuse an occupied path with `EEXIST`, which adds folder create, hard link, and recursive remove to every macOS snapshot and requires Node 24.4+ `mkdtempDisposable` for a failure no caller can reach), and a non-atomic `lstat` check before `cp`. ([Issue 55](https://github.com/aidenlx/zotlit-repo/issues/55))
- Each producer owns its rule for identifying residue. `temp-sweep.ts` owns traversal, removal, and logging through Effect's FileSystem, so worker and renderer can use the same sweep. Import Effect through its package specifier so the worker build can select its logger instead of importing the renderer logger.
- `zotero-http-node.ts` uses a dedicated Node HTTP client for desktop loopback. It sends no browser origin or user agent and does not use proxy environment variables. A known byte length avoids chunked framing, which Zotero rejects.

## Effect entry points and runtime ownership

- Plugin modules import Effect through its public specifiers. The Vite redirect applies to the kernel and the caller's source scopes. The wrapper dependency list and external packages use the upstream modules so resolution does not recurse. The bundle check verifies the expected wrapper in each entry and checks that workers exclude the renderer logger. A bundle can compile with the redirect missing, which makes this wiring check necessary.
- Both entries run on Chromium's task queue. Electron exposes Node's `setImmediate`, which Effect can select and which can starve browser messages and timers during indexing. The renderer adds the plugin logger and disables propagation of trace headers to Zotero and release hosts. The worker leaves level selection to the configured port logger. The wrapper provides the context inside synchronous Effects so a factory for asynchronous work captures the browser scheduler. Caller-provided runtime references take precedence. See [ADR 0050](0050-chunked-work-yields-via-messagechannel.md) for why the task queue uses `MessageChannel`. Node's MessageChannel lets tests use the same yield as the browser.
- `buildRuntime` injects the scheduler and logger as references and registers disposal before lazy acquisition starts. The owner can therefore roll back partial acquisition. Await `runtime.context()` before synchronous reads from any graph that can acquire asynchronously. For external reads with a startup limit, time out the join and let the scoped read continue so its later result can still arrive.
- A bridge captures the built context because ManagedRuntime clears its own context on disposal. Plain code may still read released state through that captured context. The asynchronous runners attach their fibers to the runtime or owning layer scope. On interruption, the Exit runner delivers an interrupt-only Exit, and the Promise runner rejects with `AbortError`. The feature boundary can map that outcome to a released result. For a privately forked fiber, fork inside an uninterruptible mask and restore interrupts for the wait so a cancellation cannot occur between the fork and the start of the wait. The wait interrupts the child and waits for its termination if the owner stops.
- Scoped Stream consumers start immediately so the caller can publish after acquiring them. The plain subscription flushes its dispatcher so upstream fibers started by operators such as `interruptWhen` can attach before that publication. A latest-value stream can otherwise lose intermediate edits.
- Clock adapters read the same Effect Clock in tests and production. Effect DateTime has millisecond precision, so conversion from a Temporal Instant truncates finer precision.
- `runAndForget` logs a failed run with its cause at Error level under the `bridge` category; an interrupt-only cause, such as unload, stays silent. In Vite mode `test` (Vitest), the bridge also rejects the failure as an unhandled rejection, so a test that triggers it fails. `effectBridge(runtime, { rejectsForgottenFailures })` sets the mode explicitly, and the production build sets it to off; the [unload policy](../../apps/obsidian/policies/unload.md) states the same outcome. Accepted limit: in production, a forgotten failure shows only in the developer console and the optional vault log file; a failure that the researcher must see belongs to the service or the caller, which shows a notice. Rejected: leaving the unhandled rejection in production (which bypasses the plugin's log sinks and `bridge` category), and logging alone under Vitest (which would let a consumer test pass while its forgotten Effect fails unless it asserts on logs). ([Issue 72](https://github.com/aidenlx/zotlit-repo/issues/72))
- `openScope().close()` runs through the kernel's `Effect.runPromise`, which supplies the runtime services: the plugin logger, the log level, the browser scheduler and the tracer setting. The view's captured context adds no logger, annotation, span or category, and a finalizer registered with `acquireRelease` or `addFinalizer` captures its own context, so a cleanup failure reaches the plugin log. Accepted limit: a capture logger that a test supplies to the caller gets no record of that failure, and `effect-scope.ts` keeps its lint exception for the default runner. Rejected: passing a close runner from each `openScope` caller (the view runner, the ZoteroReads lease, the item-lookup session, the worker bundle scanner and tests). The lease can close after unload through `FinalizationRegistry`, where a disposed bridge returns an interrupt Exit. ([Issue 74](https://github.com/aidenlx/zotlit-repo/issues/74))

## Worker logging and in-process transport

- An in-process RPC pair uses the same JSON codecs and structured clone boundary as the worker, so a transport defect can reproduce without a worker.
- The worker port uses its current log level for each record, so configuration changes take effect without rebuilding the runtime. The logger reports failed posts through the console to avoid recursion. The renderer uses the worker's timestamp so queue delay does not alter log chronology.

## Portable utility contracts

- Obsidian vault paths use forward slashes on every platform. `vault-path.ts` transcribes the Node POSIX basename, dirname, and join behavior so mobile code can keep the same paths without a Node import. External Obsidian paths carry the `file:` prefix before the absolute path.
- Vault capabilities classify expected conflicts from the vault cache before a host call. A matching path may differ in case. Preserve the original cause and the host's message on other vault errors so the caller can report or log it.
- `clipboard.ts` writes HTML and plain text in one clipboard item. If rich writing fails, try plain text, report the representation written, and propagate a failed fallback. This gives callers enough information to tell the user whether formatting reached the clipboard.
- `brand.ts` reads the paths of the canonical SVGs and groups them by the source palette so a renderer can apply the theme's two inks. Reject an unknown fill to surface a change in the asset palette.
- The plain cancellation boundary preserves the caller's AbortSignal reason when an interrupt-only Exit reaches an aborted signal. A user who closes a dialog stops the operation with `UserCancelled`; progress notices omit that outcome.
- Host Vite configurations define the kernel's build constants. The release process selects Stable Docs or Pre-release Docs for the release line. Local builds default to Stable Docs. The Annotation Suggester and its setting are opt-in at build time through `ANNOTATION_SUGGESTER_ENABLED`.

## Zotero HTTP boundary

Zotero can close a connection that it identifies as browser traffic, so the desktop client uses Node HTTP without browser headers or environment proxies. Measure request bodies in bytes so Zotero receives a Content-Length instead of chunked framing. Apply caller headers after setting the raw body to preserve Content-Type.

An aborted request may have reached Zotero, so the caller cannot infer whether it took effect.

An interrupted layout wait leaves the native callback inert because Obsidian supplies no unregister. Use the private workspace-file reader for restored layout and the active-leaf event runner to flush deferred opens. Reapply registered editor extensions through the editor-options hook.

Run native file and editor menu handlers synchronously in the caller's context because Obsidian consumes the menu when listeners return. Only the chosen entry's action can suspend.

## Obsidian component and event lifetimes

Register a window-local listener on the element's window and move the registration when the element moves between the main window and a pop-out.

Subscribe before registering host callbacks because callbacks such as `onLayoutReady` and `onCleanCache` can fire immediately. Obsidian's base Events interface erases specific callback argument types, so adapt them at registration. Scope closure unregisters listeners and shuts down the intake, so a late one-shot callback is harmless.

## Modal answers and settings navigation

A choice that closes the modal must survive the close callback. For SuggestModal, Obsidian closes before it reports the selection, so the modal guards the dismiss callback when it has a choice to report. Set the active window and document before opening a modal requested from a pop-out that may lack focus. This opens the modal and its follow-up dialogs in the originating window.

Resolve Settings paths by page IDs, in outermost-first order, so translated or renamed page titles leave links valid. Resolve the row from the current tab on each call because Obsidian identifies the row by its definition object and rendering replaces those objects. The test fixture transcribes Obsidian's private path resolution. Verify changes to that behavior in the running app.

## Notice lifetime

Create a progress notice at its first message and hide it when its Scope closes. Hold its reporting fiber in the Notifier layer, so the task can settle while the notice stays visible and unload can still stop it.

Wait 200 ms before showing loading to avoid a flash for fast tasks. Use a Deferred or a Fiber await so the notice cannot start the task twice. Omit a failure notice for a direct abort, user cancellation, or interrupt-only cause. A typed failure that wraps a transport abort still gets a notice. Use outcome-only notices for work that can wait on a dialog so loading text does not show while the user decides.

## Environment and device capability

Read core-plugin enablement on demand because it can change during the session. Obsidian uses its internal app ID for this vault's IndexedDB names.

Keep device-local storage scoped to the vault on its current device.

## Vault and File Manager capability

For creation, find an existing file or folder by exact path first, then look for a case variant among the parent's children. Most creates miss, so this avoids walking the full vault on a case-insensitive lookup. Create or rename under the parent's cached spelling because a disk that folds case can accept another spelling while Obsidian reports a file its parent does not hold. Use the original path to report a rename failure because Obsidian can change the file object's path.

Use the filesystem adapter to resolve a full path and to reconcile a file written directly to disk before the watcher discovers it. Other adapters have no filesystem path to return and cannot reconcile a disk write. Obsidian's cached read can reuse contents it already holds. Delegate the system versus vault trash choice to Obsidian.

The File Manager writes Properties from disk, so callers that may find an open editor use Live Text. Capture the synchronous link call at the Template rendering boundary because rendering produces links inline.

## Metadata readiness and event ordering

Wait for layout-ready before treating a clean metadata cache at startup as ready. It can report clean before vault indexing starts. Use Obsidian's `onCleanCache` because it completes immediately when parse and resolution queues are idle. The public `resolved` event reports a queue drain, which may never happen in a vault with no indexable files.

Deliver Vault and Metadata Cache events in host order from the consumer's subscription. An idle consumer receives the event before Obsidian runs its next callback, so an intake that joins multiple sources preserves their order.

## Host registration and fixtures

Tie command registration to the caller's Scope so an interrupted startup removes commands it already added. Capture the unprefixed ID before `Plugin.addCommand` changes it in place because removal takes the original ID. Hook the native view creator only when the private registry method exists. Remove a settings tab at Scope close so the native close path can run render cleanup while its services are available.

The capability layer publishes tagged events into a shared PubSub during the native callback, preserving order across event names. There is no replay.

## Live Text writes

Use the loaded editor's text when a note is open, including in another window. A native save can overwrite a disk edit with an earlier snapshot, so replace text through the view and let it save. A pending native save can queue the new text and return before the disk write. If the view rejects the exact replacement, restore its prior text so it can still accept disk changes, then run the same synchronous rewrite through the vault. A rewrite can run twice, so keep external effects out of it.

When Obsidian replaces a single span across changed lines, map the scroll snapshot over the individual edits so an unchanged block inside that span stays visible. Let invalid YAML fail the rewrite.

Reuse a case-variant parent folder and report a blocking file separately. Create the parent before calling Vault.create, because the latter requires it to exist.

## Remote requests and Promise ports

Use Obsidian's request stack for Effect HTTP calls that need to avoid the renderer CORS restrictions. Obsidian's request method lacks an abort signal, so interruption ends the wait while the transfer can continue.

## Shared plugin theme

Apply Tailwind preflight only under `zt-root`. Obsidian's unlayered controls keep their native styles.

Declare same-name mappings as compile-time references so they do not override the host's CSS variables. Use a 2 px corner for small marks, where the native small radius can turn a square swatch into a circle. For a native overlay scrollbar, pad the edge so it cannot cover content.

## Host declarations for document and metadata access

A Markdown view in pure reading mode has no edit sub-view. Let the code-block context replace its own source when available so Live Preview keeps the widget mounted. Resolve case-variant paths by exact match first, as native folder creation does.

The internal cache of file paths can supply a Graph render but may be absent. The type manager assigns widget IDs by case-insensitive name and publishes changed names in lowercase. Obsidian's embed registry selects creators by extension and rejects duplicate registration. Obsidian stops nesting after depth five. The private declarations record these interfaces from Obsidian 1.13.7 through 1.14.4.

Expose a Fiber exit as a value to plain callers. For an Effect caller, joining propagates interruption, including the case where the child interrupts its caller before the join starts. Keep the exported theme CSS hooks stable.

The Local API uses HTTP, so load the HTTPS agent on its first request. Keep connections alive to preserve the previous transport's Connection behavior.
