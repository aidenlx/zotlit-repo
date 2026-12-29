import { Effect, FiberSet, Layer } from "effect";

import { layerActiveReaderNotify } from "./active-reader.ts";
import { registerAnnotSelectNotify } from "./annot-select.ts";
import { layerWalCheckpoint } from "./freshness.ts";
import { NotifySender, layerNotifySender } from "./send.ts";

import { legacy } from "#kit/legacy.ts";
import { getLogger } from "#kit/log.ts";

const layerAnnotSelectNotify = Layer.effectDiscard(
  Effect.gen(function* () {
    const { send } = yield* NotifySender;
    const run = yield* FiberSet.makeRuntimePromise();
    yield* legacy(() => registerAnnotSelectNotify((event) => run(send(event))));
  }),
);

const logger = getLogger(["zotlit", "zotero", "notify"]);

export const layerNotify = Layer.mergeAll(
  layerWalCheckpoint,
  layerActiveReaderNotify,
  layerAnnotSelectNotify,
).pipe(
  Layer.provideMerge(layerNotifySender),
  Layer.tap(() => Effect.sync(() => logger.info("notify registered"))),
  Layer.provide(
    Layer.effectDiscard(
      Effect.acquireRelease(
        Effect.sync(() => logger.info("registering notify")),
        () => Effect.sync(() => logger.info("notify torn down")),
      ),
    ),
  ),
);
