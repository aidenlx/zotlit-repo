import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer, Scope } from "effect";
import { afterEach, vi } from "vitest";

import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import type { NativeFilesystem } from "@zotlit/obsidian-mobile/capacitor.ts";

import { layerShareSheet } from "./share-sheet.ts";

import { HostFiles } from "#obsidian/service.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

function iphoneWithSettingsOpen(cache: Map<string, Uint8Array> = new Map()) {
  const shared: string[] = [];
  let settingsOpen = true;
  const native: NativeFilesystem = {
    writeFile: async ({ path, data }) => {
      cache.set(path, new Uint8Array(Buffer.from(data, "base64")));
    },
    rmdir: async ({ path }) => {
      const inside = [...cache.keys()].filter((p) => p.startsWith(`${path}/`));
      if (inside.length === 0) throw new Error("There is no such file.");
      for (const file of inside) cache.delete(file);
    },
    open: async ({ path }) => {
      if (!cache.has(path)) throw new Error("There is no such file.");
      if (!settingsOpen) shared.push(path);
    },
  };
  const layerOf = (id: string) =>
    Layer.provide(
      layerShareSheet,
      testPluginHost({
        manifest: { id },
        closeSettings: Effect.sync(() => {
          settingsOpen = false;
        }),
      }).layer,
    );
  vi.stubGlobal("Capacitor", { Plugins: { Filesystem: native } });
  return {
    cache,
    shared,
    native,
    layerOf,
    layer: layerOf("zotlit"),
  };
}

const save = (name: string, bytes: Uint8Array<ArrayBuffer>) =>
  Effect.flatMap(HostFiles, (files) =>
    files.save({ name, type: "application/zip", bytes }),
  );

describe("save", () => {
  it.effect("opens the share sheet with each file under its own name", () =>
    Effect.gen(function* () {
      const { cache, shared, layer } = iphoneWithSettingsOpen();
      const first = new Uint8Array([80, 75, 5, 6, 0, 255]);
      const second = new Uint8Array([1, 2, 3]);
      yield* Effect.gen(function* () {
        const outcome = yield* save("log.zip", first);
        expect(outcome).toEqual({ kind: "handed-over" });
        yield* save("log.zip", second);
        expect(shared.map((path) => path.split("/").at(-1))).toEqual([
          "log.zip",
          "log.zip",
        ]);
        expect(shared.map((path) => cache.get(path))).toEqual([first, second]);
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect("fails when the sheet does not open", () =>
    Effect.gen(function* () {
      const { native, layer } = iphoneWithSettingsOpen();
      native.open = () => Promise.reject(new Error("No activity"));
      const error = yield* save("log.zip", new Uint8Array()).pipe(
        Effect.flip,
        Effect.provide(layer),
      );
      expect(error._tag).toBe("HostFileError");
    }),
  );
});

it.effect("starts the plugin where the app has no Capacitor", () =>
  Effect.gen(function* () {
    const { layer } = iphoneWithSettingsOpen();
    vi.stubGlobal("Capacitor", undefined);
    const error = yield* save("log.zip", new Uint8Array()).pipe(
      Effect.flip,
      Effect.provide(layer),
    );
    expect(error._tag).toBe("HostFileError");
  }),
);

it.effect("keeps a shared file until the plugin unloads", () =>
  Effect.gen(function* () {
    const { cache, shared, layer } = iphoneWithSettingsOpen();
    const plugin = yield* Scope.make();
    const services = yield* Scope.provide(Layer.build(layer), plugin);
    yield* save("log.zip", new Uint8Array([1])).pipe(Effect.provide(services));
    expect([...cache.keys()]).toEqual(shared);
    yield* Scope.close(plugin, Exit.void);
    expect([...cache.keys()]).toEqual([]);
  }),
);

it.effect(
  "removes the file when the plugin unloads while the sheet opens",
  () =>
    Effect.gen(function* () {
      const { cache, native, layer } = iphoneWithSettingsOpen();
      const opening = yield* Deferred.make<void>();
      native.open = () => {
        Deferred.doneUnsafe(opening, Effect.void);
        return new Promise(() => {});
      };
      const session = yield* Effect.forkChild(
        save("log.zip", new Uint8Array([1])).pipe(Effect.provide(layer)),
      );
      yield* Deferred.await(opening);
      expect(cache.size).toBe(1);
      yield* Fiber.interrupt(session);
      expect(cache.size).toBe(0);
    }),
);

it.effect("removes the files of the last session when the plugin starts", () =>
  Effect.gen(function* () {
    const { cache, layer } = iphoneWithSettingsOpen(
      new Map([
        ["zotlit-share/1/log.zip", new Uint8Array([1])],
        ["other-app/keep.bin", new Uint8Array([2])],
      ]),
    );
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(layer);
        yield* Effect.yieldNow;
        expect([...cache.keys()]).toEqual(["other-app/keep.bin"]);
      }),
    );
  }),
);

it.effect("leaves the shared file of another plugin in place", () =>
  Effect.gen(function* () {
    const { cache, shared, layerOf } = iphoneWithSettingsOpen();
    const zotlit = yield* Layer.build(layerOf("zotlit"));
    yield* save("log.zip", new Uint8Array([1])).pipe(Effect.provide(zotlit));
    const [zotlitFile] = shared;
    yield* save("log.zip", new Uint8Array([2])).pipe(
      Effect.provide(layerOf("zotlit-reader")),
    );
    expect(shared).toHaveLength(2);
    expect([...cache]).toEqual([[zotlitFile, new Uint8Array([1])]]);
  }),
);
