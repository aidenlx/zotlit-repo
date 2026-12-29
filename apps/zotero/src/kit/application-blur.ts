import { getLogger } from "@logtape/logtape";
import type { Scope } from "effect";
import { Context, Effect, FiberSet, Layer } from "effect";

import { ZoteroWindows } from "./windows.ts";

const logger = getLogger(["zotlit", "zotero", "application-blur"]);

export class ApplicationBlur extends Context.Service<
  ApplicationBlur,
  {
    /** Zotero loses focus to another app: no Zotero window is active once focus settles. */
    readonly observe: (
      listener: () => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("zotlit/zotero/ApplicationBlur") {}

export const layerApplicationBlur = Layer.effect(
  ApplicationBlur,
  Effect.map(Effect.service(ZoteroWindows), (windows) => ({
    observe: Effect.fnUntraced(function* (listener: () => void) {
      // Gecko moves focus to the next Zotero window after `deactivate`. The add-on
      // scope has no setImmediate, so Effect yields on setTimeout: after the move.
      const check = Effect.yieldNow.pipe(
        Effect.andThen(windows.focused),
        Effect.map((focused) => {
          if (focused !== null) return;
          logger.debug("application blur detected");
          listener();
        }),
      );
      yield* windows.each("any", (window) =>
        Effect.gen(function* () {
          const pending = yield* FiberSet.makeRuntime();
          yield* windows.listen(window, "deactivate", () => {
            logger.trace("scheduled deferred application blur check");
            pending(check);
          });
        }),
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() =>
          logger.debug("unregistered application blur detector"),
        ),
      );
      logger.debug("registered application blur detector");
    }),
  })),
);
