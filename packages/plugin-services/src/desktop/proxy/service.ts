import { Context, Effect, Layer, Option, Schema } from "effect";

import { proxyOriginOf } from "@zotlit/obsidian-desktop/proxy.ts";
import type { ProxyChoice } from "@zotlit/obsidian-desktop/proxy.ts";
import type { DeviceStorageError } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";

export const PROXY_KEY = "zotlit-proxy";

export const PROXY_MODES = ["system", "none", "custom"] as const;

const ProxyEntrySchema = Schema.Struct({
  mode: Schema.Literals(PROXY_MODES),
  address: Schema.String,
});
export type ProxyEntry = typeof ProxyEntrySchema.Type;

const decodeEntry = Schema.decodeUnknownOption(ProxyEntrySchema);

const DEFAULT_ENTRY: ProxyEntry = { mode: "system", address: "" };

export class ProxySetting extends Context.Service<
  ProxySetting,
  {
    readonly entered: Effect.Effect<ProxyEntry>;
    enter(change: Partial<ProxyEntry>): Effect.Effect<void, DeviceStorageError>;
    readonly choice: Effect.Effect<ProxyChoice>;
  }
>()("zotlit/proxy/ProxySetting") {}

export const layerProxySetting = Layer.effect(
  ProxySetting,
  Effect.gen(function* () {
    const device = yield* DeviceStorage;
    const entered = device.load(PROXY_KEY).pipe(
      Effect.map((stored) =>
        Option.getOrElse(decodeEntry(stored), () => DEFAULT_ENTRY),
      ),
      Effect.catch((error) =>
        Effect.as(
          Effect.logWarning("The proxy setting was not read", error),
          DEFAULT_ENTRY,
        ),
      ),
    );
    return ProxySetting.of({
      entered,
      enter: Effect.fn("ProxySetting.enter")(function* (change) {
        const current = yield* entered;
        yield* device.save(PROXY_KEY, { ...current, ...change });
      }),
      choice: Effect.map(entered, ({ mode, address }): ProxyChoice => {
        if (mode !== "custom") return mode;
        const typed = proxyOriginOf(address);
        return typed === null ? "system" : { origin: typed };
      }),
    });
  }),
);
