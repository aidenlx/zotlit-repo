import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as { Localization?: unknown }).Localization = class {};
});

import { Effect, Layer, ManagedRuntime } from "effect";

import { layerAnnotSelectNotify } from "./annot-select.ts";
import type { NotifyEventInput } from "./send.ts";
import { NotifySender } from "./send.ts";

import { layerLibrary } from "#kit/library.ts";
import { layerZoteroNotifier } from "#kit/notifier.ts";
import { layerZoteroPrefs } from "#kit/prefs.ts";
import { layerReaderKit } from "#kit/reader.ts";
import { layerCompanionPrefs } from "#prefs/index.ts";

function registerAnnotSelectNotify(
  send: (event: NotifyEventInput) => Promise<void>,
): Disposable {
  const runtime = ManagedRuntime.make(
    layerAnnotSelectNotify.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerZoteroNotifier,
          layerLibrary,
          layerReaderKit,
          layerCompanionPrefs.pipe(Layer.provide(layerZoteroPrefs)),
          Layer.succeed(NotifySender, {
            send: Effect.fnUntraced(function* (event: NotifyEventInput) {
              yield* Effect.promise(() => send(event));
            }),
          }),
        ),
      ),
    ),
  );
  runtime.runSync(Effect.void);
  return { [Symbol.dispose]: () => runtime.runSync(runtime.disposeEffect) };
}

type InternalReader = NonNullable<
  _ZoteroTypes.ReaderInstance["_internalReader"]
>;
type ReaderState = InternalReader["_state"];

// Zotero_Tabs notifies "load" for a restored reader tab; zotero-types leaves it out of Notifier.Event.
const TAB_LOAD: string = "load";

let sent: NotifyEventInput[];
let readers: _ZoteroTypes.ReaderInstance[];
let observer: { notify: _ZoteroTypes.Notifier.Notify } | undefined;

const send = (event: NotifyEventInput) => {
  sent.push(event);
  return Promise.resolve();
};

function restoredReader(itemID: number) {
  const selectedAnnotationIDs: ReaderState["selectedAnnotationIDs"] = [];
  const internal = {
    _state: {
      selectedAnnotationIDs,
    } satisfies Partial<ReaderState>,
    _updateState(this: InternalReader, state: Partial<ReaderState>) {
      Object.assign(this._state, state);
    },
  } satisfies Partial<InternalReader> as InternalReader;
  const instance = {
    itemID,
    _initPromise: Promise.resolve(),
    _internalReader: internal,
  } satisfies Partial<_ZoteroTypes.ReaderInstance> as _ZoteroTypes.ReaderInstance;
  const select = (...keys: string[]) =>
    instance._internalReader?._updateState({ selectedAnnotationIDs: keys });
  return { instance, select };
}

beforeEach(() => {
  sent = [];
  readers = [];
  observer = undefined;
  vi.stubGlobal("Zotero", {
    Prefs: {
      get: (key: string) => key === "extensions.zotlit.notify",
    },
    Items: {
      get: (id: number) => ({ parentItemID: id + 1000, libraryID: 1 }),
      getIDFromLibraryAndKey: (_libraryID: number, key: string) =>
        Number(key.slice(1)),
    },
    Notifier: {
      registerObserver(ref: { notify: _ZoteroTypes.Notifier.Notify }) {
        observer = ref;
        return "observer";
      },
      unregisterObserver() {},
    },
    Reader: {
      get _readers() {
        return readers;
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("hooks a restored reader on its tab load event, which comes with no add or select", async () => {
  using _notify = registerAnnotSelectNotify(send);
  const restored = restoredReader(22);
  readers.push(restored.instance);

  await observer?.notify(TAB_LOAD, "tab", ["reader-tab"], {});
  await vi.waitFor(() => {
    restored.select("A7", "A3");
    expect(sent).toEqual([
      {
        event: "reader/annot-select",
        itemID: 1022,
        attachmentID: 22,
        selected: [3, 7],
      },
    ]);
  });
});

it("gives an open reader its own _updateState back when the Companion stops", async () => {
  const open = restoredReader(22);
  const own = open.instance._internalReader._updateState;
  readers.push(open.instance);
  const notify = registerAnnotSelectNotify(send);
  await vi.waitFor(() =>
    expect(open.instance._internalReader._updateState).not.toBe(own),
  );

  notify[Symbol.dispose]();

  expect(open.instance._internalReader._updateState).toBe(own);
});
