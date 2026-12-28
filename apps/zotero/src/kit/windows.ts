import { Context, Effect, Exit, Layer, Scope } from "effect";

/** A window is ready for its kind after its `load` event, when its address is final. */
const KINDS = {
  main: {
    open: () => Zotero.getMainWindows() as Window[],
    url: "chrome://zotero/content/zoteroPane.xhtml",
  },
  reader: {
    open: () => [...Services.wm.getEnumerator("zotero:reader")],
    url: "chrome://zotero/content/reader.xhtml",
  },
  any: { open: () => [...Services.wm.getEnumerator(null)], url: null },
} as const;

export type WindowKind = keyof typeof KINDS;

export class ZoteroWindows extends Context.Service<
  ZoteroWindows,
  {
    /**
     * Runs `use` for each open window of `kind` and each one that opens later,
     * in a scope that closes with the window or with the caller's scope.
     * `use` must not suspend: it runs inside Zotero's window callbacks.
     */
    readonly each: (
      kind: WindowKind,
      use: (window: Window) => Effect.Effect<void, never, Scope.Scope>,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** A DOM listener. A closed window keeps it: Gecko throws on a closed window. */
    readonly listen: (
      window: Window,
      type: string,
      listener: () => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** The active Zotero window; null while another app has the focus. */
    readonly focused: Effect.Effect<Window | null>;
    readonly mostRecent: Effect.Effect<Window | null>;
  }
>()("zotlit/zotero/ZoteroWindows") {}

interface Watcher {
  readonly url: string | null;
  opened(window: Window): void;
  closed(window: Window): void;
}

/** One window-mediator listener for the Companion; each `each` call watches through it. */
export const layerZoteroWindows = Layer.effect(
  ZoteroWindows,
  Effect.gen(function* () {
    const closed = new WeakSet<Window>();
    const watchers = new Set<Watcher>();
    const listener: nsIWindowMediatorListener = {
      onOpenWindow(appWindow) {
        const window = appWindow.docShell.domWindow as Window;
        for (const watcher of watchers)
          if (watcher.url === null) watcher.opened(window);
        const onLoad = () => {
          window.removeEventListener("load", onLoad);
          for (const watcher of watchers)
            if (watcher.url !== null) watcher.opened(window);
        };
        window.addEventListener("load", onLoad);
      },
      onCloseWindow(appWindow) {
        const window = appWindow.docShell.domWindow as Window;
        closed.add(window);
        for (const watcher of watchers) watcher.closed(window);
      },
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => Services.wm.addListener(listener)),
      () => Effect.sync(() => Services.wm.removeListener(listener)),
    );

    const each = Effect.fnUntraced(function* (
      kind: WindowKind,
      use: (window: Window) => Effect.Effect<void, never, Scope.Scope>,
    ) {
      const { open, url } = KINDS[kind];
      const parent = yield* Effect.scope;
      const context = yield* Effect.context<never>();
      const runSync = Effect.runSyncWith(context);
      const scopes = new Map<Window, Scope.Closeable>();
      const watcher: Watcher = {
        url,
        opened(window) {
          if (scopes.has(window)) return;
          if (url !== null && window.location.href !== url) return;
          const scope = Scope.forkUnsafe(parent);
          scopes.set(window, scope);
          runSync(Scope.provide(use(window), scope));
        },
        closed(window) {
          const scope = scopes.get(window);
          scopes.delete(window);
          if (scope) runSync(Scope.close(scope, Exit.void));
        },
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          for (const window of open()) watcher.opened(window);
          watchers.add(watcher);
        }),
        () => Effect.sync(() => watchers.delete(watcher)),
      );
    });

    return {
      each,
      listen: Effect.fnUntraced(function* (
        window: Window,
        type: string,
        listener: () => void,
      ) {
        yield* Effect.acquireRelease(
          Effect.sync(() => window.addEventListener(type, listener)),
          () =>
            Effect.sync(() => {
              if (!closed.has(window))
                window.removeEventListener(type, listener);
            }),
        );
      }),
      focused: Effect.sync(() => Services.focus.activeWindow),
      mostRecent: Effect.sync(
        () => Services.wm.getMostRecentWindow(null) as Window | null,
      ),
    };
  }),
);
