import { Effect, ManagedRuntime } from "effect";
import { afterEach, expect, it } from "vitest";

import {
  layerMainWindows,
  MainWindowHooks,
  MainWindows,
} from "./main-windows.ts";

interface FakeView {
  loaded: boolean;
  ownerDocument: { defaultView: FakeWindow };
}

interface FakeWindow {
  document: { readyState: string };
  ZoteroPane: { libraryViews?: FakeView[] };
}

const fakeWindow = (libraryViews?: FakeView[]): FakeWindow => ({
  document: { readyState: "complete" },
  ZoteroPane: { libraryViews },
});

function openView(window: FakeWindow, loaded: boolean) {
  const view = { loaded, ownerDocument: { defaultView: window } };
  window.ZoteroPane.libraryViews?.push(view);
  return view as FakeView & _ZoteroTypes.LibraryView;
}

function watchLibraries(windows: FakeWindow[]) {
  (globalThis as { Zotero?: unknown }).Zotero = {
    getMainWindows: () => windows,
  };
  const hooks = new MainWindowHooks();
  const events: string[] = [];
  const runtime = ManagedRuntime.make(layerMainWindows(hooks));
  const watching = runtime.runPromise(
    Effect.gen(function* () {
      const mainWindows = yield* MainWindows;
      yield* mainWindows.eachLibrary(() =>
        Effect.acquireRelease(
          Effect.sync(() => events.push("open")),
          () => Effect.sync(() => events.push("close")),
        ),
      );
      return yield* Effect.never;
    }).pipe(Effect.scoped),
  );
  watching.catch(() => {});
  return { hooks, events, [Symbol.asyncDispose]: () => runtime.dispose() };
}

afterEach(() => {
  delete (globalThis as { Zotero?: unknown }).Zotero;
});

it("waits for the load hook of a library tab that still loads", async () => {
  const window = fakeWindow([]);
  const view = openView(window, false);
  await using watch = watchLibraries([window]);
  expect(watch.events).toEqual([]);

  view.loaded = true;
  watch.hooks.libraryViews.opened(view);

  expect(watch.events).toEqual(["open"]);
});

it("closes the scope of a library tab before its unload hook returns", async () => {
  const window = fakeWindow([]);
  const view = openView(window, true);
  await using watch = watchLibraries([window]);

  watch.hooks.libraryViews.closed(view);

  expect(watch.events).toEqual(["open", "close"]);
});

it("takes the main window of Zotero 9 and 10 as its library", async () => {
  await using watch = watchLibraries([fakeWindow()]);

  expect(watch.events).toEqual(["open"]);
});
