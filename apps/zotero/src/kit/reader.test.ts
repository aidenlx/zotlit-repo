import { Effect, Layer, ManagedRuntime } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { layerReaderKit, ReaderKit } from "./reader.ts";

const MENU = "createViewContextMenu";
type Handler = (event: _ZoteroTypes.Reader.EventParams<typeof MENU>) => void;
interface Listener {
  type: string;
  handler: Handler;
  pluginID: string;
}

const OTHER_ADDON = "other@example.invalid";
let listeners: Listener[];

/** `xpcom/reader.js` of Zotero 9.0.3, with the inverted filter of its unregister. */
beforeEach(() => {
  listeners = [];
  vi.stubGlobal("Zotero", {
    Reader: {
      registerEventListener(type: string, handler: Handler, pluginID: string) {
        listeners.push({ type, handler, pluginID });
      },
      unregisterEventListener(type: string, handler: Handler) {
        listeners = listeners.filter(
          (listener) => listener.type === type && listener.handler === handler,
        );
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function openMenu(): string[] {
  const labels: string[] = [];
  const event = {
    reader: {} as _ZoteroTypes.ReaderInstance,
    params: {},
    append: ({ label }: { label: string }) => void labels.push(label),
  };
  for (const { handler } of listeners) handler(event);
  return labels;
}

async function startCompanion(handler: Handler) {
  const runtime = ManagedRuntime.make(
    Layer.effectDiscard(
      Effect.flatMap(Effect.service(ReaderKit), (readers) =>
        readers.onMenu(MENU, handler),
      ),
    ).pipe(Layer.provide(layerReaderKit)),
  );
  await runtime.runPromise(Effect.void);
  return runtime;
}

const addOther = () =>
  listeners.push({
    type: MENU,
    handler: ({ append }) => append({ label: "Other", onCommand() {} }),
    pluginID: OTHER_ADDON,
  });

it("keeps the reader menu of another add-on when the Companion stops on Zotero 9.0.3", async () => {
  const companion = await startCompanion(({ append }) =>
    append({ label: "ZotLit", onCommand() {} }),
  );
  addOther();

  await companion.dispose();

  expect(openMenu()).toContain("Other");
});

it("shows the entry of the next add-on after our menu handler fails", async () => {
  await using _companion = await startCompanion(() => {
    throw new Error("the attachment is gone");
  });
  addOther();

  expect(openMenu()).toEqual(["Other"]);
});
