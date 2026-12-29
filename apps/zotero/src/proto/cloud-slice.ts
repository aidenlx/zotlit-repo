import { Context, Effect, Layer, SubscriptionRef } from "effect";

// PROTOTYPE. A stand-in of the Cloud action: no network, one status text.
import type { SliceState } from "./status.ts";

export class SliceCloud extends Context.Service<
  SliceCloud,
  {
    readonly state: SubscriptionRef.SubscriptionRef<SliceState>;
    readonly use: Effect.Effect<void>;
  }
>()("zotlit/zotero/SliceCloud") {}

export const layerSliceCloud = Layer.effect(
  SliceCloud,
  Effect.gen(function* () {
    const state = yield* SubscriptionRef.make<SliceState>("idle");
    return SliceCloud.of({
      state,
      use: Effect.gen(function* () {
        yield* SubscriptionRef.set(state, "connecting");
        yield* Effect.sleep("300 millis");
        yield* SubscriptionRef.set(state, "ready");
      }),
    });
  }),
);
