import { Context, Effect, Exit, FiberSet, Layer, Scope } from "effect";

/** `addon/prefs.xhtml` sends it with the pane as its subject when the pane loads. */
const PANE_TOPIC = "zotlit-prefs-pane-load";

export interface PrefsPane {
  readonly root: Element;
  readonly window: Window;
}

function paneOf(subject: unknown): PrefsPane | undefined {
  if (
    typeof subject !== "object" ||
    subject === null ||
    !("ownerDocument" in subject)
  )
    return undefined;
  const root = subject as Element;
  const window = root.ownerDocument.defaultView;
  return window ? { root, window } : undefined;
}

export class PrefsPaneEvents extends Context.Service<
  PrefsPaneEvents,
  {
    /**
     * Runs `use` for each ZotLit settings pane that loads, in a scope that
     * closes with the pane or with the caller's scope. `use` must not suspend:
     * it runs inside the load event of the pane.
     */
    readonly each: <R>(
      use: (pane: PrefsPane) => Effect.Effect<void, never, R | Scope.Scope>,
    ) => Effect.Effect<void, never, R | Scope.Scope>;
  }
>()("zotlit/zotero/PrefsPaneEvents") {}

export const layerPrefsPaneEvents = Layer.succeed(PrefsPaneEvents, {
  each: Effect.fnUntraced(function* <R>(
    use: (pane: PrefsPane) => Effect.Effect<void, never, R | Scope.Scope>,
  ) {
    const parent = yield* Effect.scope;
    const context = yield* Effect.context<R>();
    const runSync = Effect.runSyncWith(context);
    const runFork = yield* FiberSet.makeRuntime();
    const observer = {
      observe(subject: unknown) {
        const pane = paneOf(subject);
        if (!pane) return;
        const { root } = pane;
        const scope = Scope.forkUnsafe(parent);
        const onUnload = () => {
          runFork(Scope.close(scope, Exit.void));
        };
        const opened = Effect.andThen(
          Effect.acquireRelease(
            Effect.sync(() => root.addEventListener("unload", onUnload)),
            () =>
              Effect.sync(() => root.removeEventListener("unload", onUnload)),
          ),
          use(pane),
        );
        runSync(Scope.provide(opened, scope));
      },
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => Services.obs.addObserver(observer, PANE_TOPIC)),
      () =>
        Effect.sync(() => Services.obs.removeObserver(observer, PANE_TOPIC)),
    );
  }),
});
