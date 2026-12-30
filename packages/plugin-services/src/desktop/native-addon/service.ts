import type { PackLibraryDevice } from "#desktop/managed-binary/pack-library.ts";
import { Context, Effect, Layer } from "effect";

import type { CloneMethod } from "@zotlit/obsidian-desktop/clone-file.ts";
import { cloneMethod } from "@zotlit/obsidian-desktop/clone-file.ts";
import { loadNativeAddon } from "@zotlit/obsidian-desktop/native-addon.ts";
import type { NativeAddonStatus } from "@zotlit/plugin-kernel/worker/native-addon-status.ts";

import {
  desktopDevice,
  makePackLibrary,
} from "#desktop/managed-binary/pack-library.ts";

export class NativeAddon extends Context.Service<
  NativeAddon,
  {
    readonly status: Effect.Effect<NativeAddonStatus>;
    readonly cloneMethod: Effect.Effect<CloneMethod>;
  }
>()("zotlit/native-addon/NativeAddon") {}

export const makeNativeAddon = Effect.fn("NativeAddon.make")(function* (
  device: PackLibraryDevice,
) {
  const opened = yield* makePackLibrary(device, {
    name: "native",
    label: "Native Addon",
    suffix: "node",
    load: loadNativeAddon,
  });
  const status = opened.pipe(
    Effect.map((opening): NativeAddonStatus => {
      switch (opening.kind) {
        case "ready":
          return { kind: "ready", library: opening.library };
        case "unsupported-platform":
          return opening;
        case "unwritable":
          return {
            kind: "failed",
            detail: `ZotLit could not save it in ${opening.folder}: ${opening.error}`,
          };
        case "pack-damaged":
        case "refused":
          return { kind: "failed", detail: opening.error };
      }
    }),
    Effect.withSpan("NativeAddon.status"),
  );
  return NativeAddon.of({
    status,
    cloneMethod: yield* Effect.cached(
      Effect.map(status, (now) => cloneMethod(now)),
    ),
  });
});

export const layerNativeAddon = Layer.effect(
  NativeAddon,
  Effect.suspend(() => makeNativeAddon(desktopDevice())),
);
