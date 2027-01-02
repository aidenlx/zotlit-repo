import { Effect, Layer } from "effect";

import { layerActiveReaderNotify } from "./active-reader.ts";
import { layerAnnotSelectNotify } from "./annot-select.ts";
import { layerWalCheckpoint } from "./freshness.ts";
import { layerNotifySender } from "./send.ts";

import { getLogger } from "#kit/log.ts";

const logger = getLogger(["zotlit", "zotero", "notify"]);

export const layerNotify = (version: string) =>
  Layer.mergeAll(
    layerWalCheckpoint,
    layerActiveReaderNotify,
    layerAnnotSelectNotify,
  ).pipe(
    Layer.provideMerge(layerNotifySender(version)),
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
