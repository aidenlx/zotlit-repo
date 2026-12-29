import type { Scope } from "effect";
import { Context, Effect, Layer } from "effect";

import type { ScopedUse } from "./window-hook.ts";
import { WindowHook } from "./window-hook.ts";

const URLS = {
  main: "chrome://zotero/content/zoteroPane.xhtml",
  reader: "chrome://zotero/content/reader.xhtml",
} as const;

/** A window has its final address, and is ready for its kind, after its `load` event. */
const OPEN = {
  main: () =>
    (Zotero.getMainWindows() as Window[]).filter(
      (window) => window.location.href === URLS.main,
    ),
  reader: () =>
    [...Services.wm.getEnumerator("zotero:reader")].filter(
      (window) => window.location.href === URLS.reader,
    ),
  any: () => [...Services.wm.getEnumerator(null)],
} as const;

export type WindowKind = keyof typeof OPEN;

export class ZoteroWindows extends Context.Service<
  ZoteroWindows,
  {
    readonly each: (
      kind: WindowKind,
      use: ScopedUse<Window>,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** A closed window keeps the listener: Gecko throws on a closed window. */
    readonly listen: (
      window: Window,
      type: string,
      listener: () => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** The active Zotero window; null while another app has the focus. */
    readonly focused: Effect.Effect<Window | null>;
    readonly mostRecent: Effect.Effect<Window | null>;
    readonly mostRecentMain: Effect.Effect<Window | null>;
  }
>()("zotlit/zotero/ZoteroWindows") {}

export const layerZoteroWindows = Layer.effect(
  ZoteroWindows,
  Effect.gen(function* () {
    const closed = new WeakSet<Window>();
    const hooks = {
      main: new WindowHook<Window>(),
      reader: new WindowHook<Window>(),
      any: new WindowHook<Window>(),
    } satisfies Record<WindowKind, unknown>;
    const listener: nsIWindowMediatorListener = {
      onOpenWindow(appWindow) {
        const window = appWindow.docShell.domWindow as Window;
        hooks.any.opened(window);
        const onLoad = () => {
          window.removeEventListener("load", onLoad);
          const { href } = window.location;
          if (href === URLS.main) hooks.main.opened(window);
          else if (href === URLS.reader) hooks.reader.opened(window);
        };
        window.addEventListener("load", onLoad);
      },
      onCloseWindow(appWindow) {
        const window = appWindow.docShell.domWindow as Window;
        closed.add(window);
        for (const hook of Object.values(hooks)) hook.closed(window);
      },
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => Services.wm.addListener(listener)),
      () => Effect.sync(() => Services.wm.removeListener(listener)),
    );

    return {
      each: Effect.fn("ZoteroWindows.each")(
        (kind: WindowKind, use: ScopedUse<Window>) =>
          hooks[kind].each(OPEN[kind], use),
      ),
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
      mostRecentMain: Effect.sync(() => Zotero.getMainWindow()),
    };
  }),
);
