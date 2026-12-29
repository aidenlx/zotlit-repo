import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as { Localization?: unknown }).Localization = class {};
});

import { Effect, Layer, ManagedRuntime } from "effect";

import { layerActiveReaderNotify } from "./active-reader.ts";
import type { NotifyEventInput } from "./send.ts";
import { NotifySender } from "./send.ts";

import { layerLibrary } from "#kit/library.ts";
import { layerZoteroNotifier } from "#kit/notifier.ts";
import { layerZoteroPrefs } from "#kit/prefs.ts";
import { layerReaderKit } from "#kit/reader.ts";
import { layerZoteroWindows } from "#kit/windows.ts";
import { layerCompanionPrefs } from "#prefs/index.ts";

function registerActiveReaderNotify(
  send: (event: NotifyEventInput) => Promise<void>,
): Disposable {
  const runtime = ManagedRuntime.make(
    layerActiveReaderNotify.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerZoteroNotifier,
          layerZoteroWindows,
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

const READER_WINDOW_URL = "chrome://zotero/content/reader.xhtml";
const MAIN_WINDOW_URL = "chrome://zotero/content/zoteroPane.xhtml";

class FakeWindow extends EventTarget {
  closed = false;
  readonly location: { href: string };
  reader?: _ZoteroTypes.ReaderInstance;
  Zotero_Tabs?: { selectedID: string };

  constructor(href: string) {
    super();
    this.location = { href };
  }

  override addEventListener(
    ...args: Parameters<EventTarget["addEventListener"]>
  ): void {
    if (this.closed) throw new Error("dead object");
    super.addEventListener(...args);
  }

  override removeEventListener(
    ...args: Parameters<EventTarget["removeEventListener"]>
  ): void {
    if (this.closed) throw new Error("dead object");
    super.removeEventListener(...args);
  }
}

const reader = (itemID: number) => ({ itemID }) as _ZoteroTypes.ReaderInstance;

function appWindowOf(window: FakeWindow): nsIAppWindow {
  const docShell = {
    domWindow: window as mozIDOMWindowProxy,
  } satisfies Partial<nsIDocShell>;
  return { docShell } satisfies Partial<nsIAppWindow>;
}

let sent: NotifyEventInput[];
let readerWindows: FakeWindow[];
let main: FakeWindow;
let tabs: Map<string, _ZoteroTypes.ReaderInstance>;
let mediator: nsIWindowMediatorListener | undefined;

const send = (event: NotifyEventInput) => {
  sent.push(event);
  return Promise.resolve();
};

const activeAttachments = () =>
  sent.map((event) =>
    event.event === "reader/active" ? event.attachmentID : event.event,
  );

function openReaderWindow(attachmentID: number): FakeWindow {
  const window = new FakeWindow(READER_WINDOW_URL);
  window.reader = reader(attachmentID);
  readerWindows.push(window);
  mediator?.onOpenWindow(appWindowOf(window));
  window.dispatchEvent(new Event("load"));
  return window;
}

beforeEach(() => {
  sent = [];
  readerWindows = [];
  mediator = undefined;
  main = new FakeWindow(MAIN_WINDOW_URL);
  main.Zotero_Tabs = { selectedID: "reader-tab" };
  tabs = new Map([["reader-tab", reader(11)]]);
  vi.stubGlobal("Zotero", {
    Prefs: {
      get: (key: string) => key === "extensions.zotlit.notify",
    },
    Items: {
      get: (id: number) => ({ parentItemID: id + 1000, libraryID: 1 }),
      getIDFromLibraryAndKey: () => false,
    },
    Notifier: {
      registerObserver: () => "observer",
      unregisterObserver() {},
    },
    Reader: { getByTabID: (id: string) => tabs.get(id) },
    getMainWindows: () => [main],
    getMainWindow: () => main,
  });
  vi.stubGlobal("Services", {
    focus: { activeWindow: main },
    wm: {
      getEnumerator: () => readerWindows,
      getMostRecentWindow: () => main,
      addListener(listener: nsIWindowMediatorListener) {
        mediator = listener;
      },
      removeListener() {
        mediator = undefined;
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("reports the reader of a main window that the researcher returns to without a tab change", () => {
  using _notify = registerActiveReaderNotify(send);
  const window = openReaderWindow(22);

  main.dispatchEvent(new Event("activate"));
  window.dispatchEvent(new Event("activate"));
  main.dispatchEvent(new Event("activate"));

  expect(activeAttachments()).toEqual([11, 22, 11, 22, 11]);
});

it("follows a reader window that opens after registration", () => {
  using _notify = registerActiveReaderNotify(send);
  const window = openReaderWindow(22);
  main.dispatchEvent(new Event("activate"));

  window.dispatchEvent(new Event("activate"));

  expect(activeAttachments()).toEqual([11, 22, 11, 22]);
});

it("drops a closed reader window without calling its DOM methods", () => {
  const notify = registerActiveReaderNotify(send);
  const window = openReaderWindow(22);

  window.closed = true;
  readerWindows = readerWindows.filter((open) => open !== window);
  mediator?.onCloseWindow(appWindowOf(window));

  expect(() => notify[Symbol.dispose]()).not.toThrow();
});
