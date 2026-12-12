import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as { Localization?: unknown }).Localization = class {};
});

import { registerAnnotSelectNotify } from "./annot-select.ts";
import type { NotifyEventInput } from "./send.ts";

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
    } satisfies Partial<ReaderState> as ReaderState,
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

  await observer?.notify(
    TAB_LOAD as _ZoteroTypes.Notifier.Event,
    "tab",
    ["reader-tab"],
    {},
  );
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
