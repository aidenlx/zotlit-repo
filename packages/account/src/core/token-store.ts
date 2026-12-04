import type { Redacted } from "effect";
import { Effect, Layer, Option, Ref } from "effect";

import { TokenStore } from "./ports.ts";

export const layerMemoryTokenStore = Layer.effect(
  TokenStore,
  Effect.gen(function* () {
    const held = yield* Ref.make(Option.none<Redacted.Redacted>());
    return TokenStore.of({
      read: Ref.get(held),
      write: Effect.fn("TokenStore.write")(function* (refreshToken) {
        yield* Ref.set(held, Option.some(refreshToken));
      }),
      clear: Ref.set(held, Option.none()),
    });
  }),
);
