import type { Scope } from "effect";
import { Context, Effect, Layer } from "effect";

import type { ScopedUse } from "./window-hook.ts";
import { WindowHook } from "./window-hook.ts";

type MainWindow = _ZoteroTypes.MainWindow;
type LibraryView = _ZoteroTypes.LibraryView;

/** Outside the runtime: Zotero 11 can call a window hook before `startup` ends. */
export class MainWindowHooks {
  readonly windows = new WindowHook<Window>();
  readonly libraryViews = new WindowHook<LibraryView>();
}

export interface LibraryPane {
  readonly window: Window;
  /** Takes the base id: Zotero 11 adds a suffix to it in each library tab but the first. */
  readonly getElement: (id: string) => Element | null;
}

export class MainWindows extends Context.Service<
  MainWindows,
  {
    readonly each: (
      use: ScopedUse<Window>,
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** A library is a library tab in Zotero 11 and the main window in Zotero 9 and 10. */
    readonly eachLibrary: (
      use: ScopedUse<LibraryPane>,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("zotlit/zotero/MainWindows") {}

const libraryViewsOf = (window: Window) =>
  (window as MainWindow).ZoteroPane?.libraryViews;

const loadedWindows = (): Window[] =>
  Zotero.getMainWindows().filter(
    (window) => window.document.readyState === "complete",
  );

const loadedLibraryViews = (): LibraryView[] =>
  Zotero.getMainWindows().flatMap((window) =>
    Array.from(libraryViewsOf(window) ?? []).filter((view) => view.loaded),
  );

export const layerMainWindows = (hooks: MainWindowHooks) =>
  Layer.succeed(MainWindows, {
    each: Effect.fn("MainWindows.each")((use: ScopedUse<Window>) =>
      hooks.windows.each(loadedWindows, use),
    ),
    eachLibrary: Effect.fn("MainWindows.eachLibrary")(function* (
      use: ScopedUse<LibraryPane>,
    ) {
      yield* hooks.windows.each(loadedWindows, (window) =>
        libraryViewsOf(window)
          ? Effect.void
          : use({
              window,
              getElement: (id) => window.document.getElementById(id),
            }),
      );
      yield* hooks.libraryViews.each(loadedLibraryViews, (view) =>
        use({
          window: view.ownerDocument.defaultView as Window,
          getElement: (id) => view.getElement(id),
        }),
      );
    }),
  });
