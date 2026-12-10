import { Effect, FiberSet, Layer } from "effect";

import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { logAndContinue } from "@zotlit/plugin-kernel/effect-log.ts";

import type { ProtocolHandler } from "./feature.ts";

/**
 * The handlers run on the layer, so that an unload interrupts the work that still
 * runs. Obsidian itself removes the registered handlers at unload.
 */
export const layerProtocolHandlers = (
  handlers: readonly ProtocolHandler[],
): Layer.Layer<never, never, PluginHost> =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const host = yield* PluginHost;
      const runs = yield* FiberSet.make();
      const run = yield* FiberSet.runtime(runs)();
      for (const { action, handle } of handlers)
        host.registerObsidianProtocolHandler(action, (data) =>
          // Returns the fiber, so that a test can join it.
          run(
            handle(data).pipe(
              logAndContinue("Protocol handler failed", "protocol", { action }),
            ),
          ),
        );
    }),
  );
