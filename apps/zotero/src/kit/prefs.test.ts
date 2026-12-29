import { Effect, Layer, ManagedRuntime } from "effect";
import { afterEach, expect, it } from "vitest";

import { layerZoteroPrefs, ZoteroPrefs } from "./prefs.ts";

afterEach(() => {
  delete (globalThis as { Zotero?: unknown }).Zotero;
});

it("unregisters the settings pane when the Companion stops while Zotero registers it", async () => {
  const registering = Promise.withResolvers<string>();
  const called = Promise.withResolvers<void>();
  const unregistered: string[] = [];
  (globalThis as { Zotero?: unknown }).Zotero = {
    PreferencePanes: {
      register() {
        called.resolve();
        return registering.promise;
      },
      unregister(id: string) {
        unregistered.push(id);
      },
    },
  };
  const runtime = ManagedRuntime.make(
    Layer.effectDiscard(
      Effect.gen(function* () {
        const prefs = yield* ZoteroPrefs;
        yield* prefs.pane({
          pluginID: "zotlit@aidenlx.site",
          src: "prefs.xhtml",
        });
      }),
    ).pipe(Layer.provide(layerZoteroPrefs)),
  );
  const built = runtime.context().catch(() => {});
  await called.promise;

  const disposed = runtime.dispose();
  registering.resolve("zotlit-pane");
  await disposed;
  await built;

  expect(unregistered).toEqual(["zotlit-pane"]);
});
