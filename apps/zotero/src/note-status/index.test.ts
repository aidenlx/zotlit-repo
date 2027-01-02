import type { FluentMessage } from "#lib/l10n.ts";
import { Effect, Layer, ManagedRuntime } from "effect";
import { MixedScheduler, Scheduler } from "effect/Scheduler";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { layerZoteroEnv } from "#kit/env.ts";
import { layerZoteroFiles } from "#kit/files.ts";
import { layerCompanionHttpClient } from "#kit/http.ts";
import { layerItemTree } from "#kit/item-tree.ts";
import { layerLibrary } from "#kit/library.ts";
import { layerMainWindows, MainWindowHooks } from "#kit/main-windows.ts";
import { layerMenus } from "#kit/menus.ts";
import { layerZoteroPrefs } from "#kit/prefs.ts";
import { layerProgressNotice } from "#kit/progress-notice.ts";
import { layerZoteroWindows } from "#kit/windows.ts";

const fetch = vi.fn<typeof globalThis.fetch>();
let columns: Map<string, _ZoteroTypes.ItemTreeManager.ItemTreeColumnOptions>;
let mainWindows: FakeWindow[];

class FakeWindow extends EventTarget {
  readonly document = { readyState: "complete" } as Document;
}

const answer = (keys: string[]) => async () => Response.json({ keys });

const activate = async (window: FakeWindow) => {
  window.dispatchEvent(new Event("activate"));
  await vi.advanceTimersByTimeAsync(1);
};

const cell = (item: Pick<Zotero.Item, "key" | "libraryID">) =>
  columns.get("obsidian-note")?.dataProvider?.(item as Zotero.Item);

beforeEach(() => {
  vi.useFakeTimers();
  fetch.mockReset().mockImplementation(answer([]));
  columns = new Map();
  mainWindows = [new FakeWindow()];
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal(
    "Localization",
    class {
      formatValue = async (id: string) => id;
    },
  );
  vi.stubGlobal("Services", {
    wm: { addListener() {}, removeListener() {} },
  });
  vi.stubGlobal("Zotero", {
    getMainWindows: () => mainWindows,
    Prefs: {
      get: (key: string) =>
        key === "extensions.zotero.zotlit.localToken"
          ? "test-token"
          : "http://localhost:9091",
    },
    Profile: { dir: "/profile" },
    DataDirectory: { dir: "/data" },
    File: { pathToFileURI: (path: string) => `file://${path}` },
    Libraries: { get: () => ({ libraryType: "user" }) },
    MenuManager: { registerMenu: () => "menu" },
    ItemTreeManager: {
      registerColumn(
        column: _ZoteroTypes.ItemTreeManager.ItemTreeColumnOptions,
      ) {
        columns.set(column.dataKey, column);
        return column.dataKey;
      },
      unregisterColumn: (key: string) => columns.delete(key),
      refreshColumns() {},
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function startNoteStatus() {
  const { L10n } = await import("#kit/l10n.ts");
  const { layerNoteStatus } = await import("./index.ts");
  const { layerCompanionPrefs } = await import("#prefs/index.ts");
  const hooks = new MainWindowHooks();
  const runtime = ManagedRuntime.make(
    layerNoteStatus("2.3.0").pipe(
      Layer.provide(
        Layer.mergeAll(
          layerCompanionHttpClient,
          layerZoteroPrefs,
          layerItemTree,
          layerLibrary,
          layerMainWindows(hooks),
          layerMenus,
          layerProgressNotice,
          layerZoteroEnv,
          layerZoteroFiles,
          layerCompanionPrefs.pipe(Layer.provide(layerZoteroPrefs)),
          layerZoteroWindows,
          Layer.succeed(L10n, {
            formatValue: Effect.fnUntraced(function* ({ id }: FluentMessage) {
              return yield* Effect.succeed(id);
            }),
          }),
        ),
      ),
      // Fake timers hold setImmediate, so the fibers of the test run on microtasks.
      Layer.provideMerge(Layer.succeed(Scheduler, new MixedScheduler("sync"))),
    ),
  );
  await runtime.runPromise(Effect.void);
  await vi.advanceTimersByTimeAsync(1);
  return { hooks, [Symbol.asyncDispose]: () => runtime.dispose() };
}

it("marks the items that Obsidian names", async () => {
  fetch.mockImplementation(answer(["ABCD2345"]));
  await using _status = await startNoteStatus();

  expect(cell({ key: "ABCD2345", libraryID: 1 })).toBe("1");
  expect(cell({ key: "WXYZ6789", libraryID: 1 })).toBe("");
  const [url, init] = fetch.mock.calls[0] as [URL, RequestInit];
  expect(String(url)).toBe("http://localhost:9091/zotlit/v1/literature-notes");
  const headers = new Headers(init.headers);
  expect(headers.get("x-zotlit-client-version")).toBe("2.3.0");
  expect(headers.get("authorization")).toBe("Bearer test-token");
});

it("asks Obsidian again on an activation 5 seconds after the last request", async () => {
  const [window] = mainWindows;
  await using _status = await startNoteStatus();

  await vi.advanceTimersByTimeAsync(4_997);
  await activate(window!);
  expect(fetch).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(1);
  await activate(window!);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("ends a request that Obsidian does not answer, and refreshes on a later activation", async () => {
  fetch.mockImplementationOnce(() => new Promise(() => {}));
  const [window] = mainWindows;
  await using _status = await startNoteStatus();

  await vi.advanceTimersByTimeAsync(59_997);
  await activate(window!);
  await vi.advanceTimersByTimeAsync(1);
  expect(fetch).toHaveBeenCalledTimes(1);

  await activate(window!);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("drops a main window when it closes", async () => {
  const [window] = mainWindows;
  const status = await startNoteStatus();

  status.hooks.windows.closed(window as Window);
  await vi.advanceTimersByTimeAsync(5_000);
  await activate(window!);
  expect(fetch).toHaveBeenCalledTimes(1);

  const release = vi.spyOn(window!, "removeEventListener");
  await status[Symbol.asyncDispose]();
  expect(release).not.toHaveBeenCalled();
});
