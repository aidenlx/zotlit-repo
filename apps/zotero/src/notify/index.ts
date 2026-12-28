import { Effect, Fiber, FiberSet, Layer, Stream } from "effect";

import { layerActiveReaderNotify } from "./active-reader.ts";
import { registerAnnotSelectNotify } from "./annot-select.ts";
import type {
  WalCheckpointStatus,
  ManualCheckpointOutcome,
} from "./freshness.ts";
import { WalCheckpoint, layerWalCheckpoint } from "./freshness.ts";
import { NotifySender, layerNotifySender } from "./send.ts";

import { legacy } from "#kit/legacy.ts";
import { logger as appLogger } from "#lib/logger.ts";

const logger = appLogger.getChild(["notify", "freshness"]);

/** The checkpoint as the Database Status control reads it, until that control is on Effect. */
export interface WalCheckpointPort {
  status(): WalCheckpointStatus;
  writeNow(): Promise<ManualCheckpointOutcome>;
  onChange(listener: () => void): () => void;
}

export const checkpointPort = Effect.gen(function* () {
  const checkpoint = yield* WalCheckpoint;
  const context = yield* Effect.context<never>();
  const runSync = Effect.runSyncWith(context);
  const run = yield* FiberSet.makeRuntime();
  const runPromise = yield* FiberSet.makeRuntimePromise();
  return {
    status: () => runSync(checkpoint.status),
    writeNow: () => runPromise(checkpoint.writeNow),
    onChange(listener) {
      const fiber = run(
        Stream.runForEach(checkpoint.changes, () =>
          Effect.sync(() => {
            try {
              listener();
            } catch (error) {
              logger.warning("wal checkpoint status listener failed", {
                error,
              });
            }
          }),
        ),
      );
      return () => {
        run(Fiber.interrupt(fiber));
      };
    },
  } satisfies WalCheckpointPort;
});

const layerAnnotSelectNotify = Layer.effectDiscard(
  Effect.gen(function* () {
    const { send } = yield* NotifySender;
    const run = yield* FiberSet.makeRuntimePromise();
    yield* legacy(() => registerAnnotSelectNotify((event) => run(send(event))));
  }),
);

export const layerNotify = Layer.mergeAll(
  layerWalCheckpoint,
  layerActiveReaderNotify,
  layerAnnotSelectNotify,
).pipe(Layer.provideMerge(layerNotifySender));
