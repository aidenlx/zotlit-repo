import { Effect, Layer } from "effect";

import { Browser } from "#core/ports.ts";

export const layerBrowser = Layer.succeed(
  Browser,
  Browser.of({
    open: Effect.fn("Browser.open")((url) =>
      Effect.sync(() => {
        window.open(url);
      }),
    ),
  }),
);
