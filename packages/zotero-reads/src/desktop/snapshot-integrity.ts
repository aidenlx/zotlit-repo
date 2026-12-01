import * as BrowserWorker from "@effect/platform-browser/BrowserWorker";
import { Effect, Layer, Schema } from "effect";
import { RpcClient, RpcClientError } from "effect/rpc";
import { WorkerError } from "effect/workers/WorkerError";

import type { SnapshotCheck } from "./snapshot-integrity-check.ts";
import {
  SnapshotIntegrity,
  snapshotFailure,
  verifySnapshotInProcess,
} from "./snapshot-integrity-check.ts";

import { DbUnavailable } from "#contract/db-unavailable.ts";
import { SNAPSHOT_INTEGRITY_WORKER } from "#contract/worker-signal.ts";
import { spawnWorker } from "#worker/worker-launch.ts";

const isDbUnavailable = Schema.is(DbUnavailable);
const isRpcClientError = Schema.is(RpcClientError.RpcClientError);
const isWorkerError = Schema.is(WorkerError);

const invalidReply = () =>
  DbUnavailable.make({
    message: "Invalid database snapshot verification reply",
  });

export type VerifySnapshot = (
  path: string,
  check: SnapshotCheck,
) => Effect.Effect<void, DbUnavailable>;

export function snapshotVerifier(workerUrl: string): VerifySnapshot {
  return typeof Worker === "undefined"
    ? verifySnapshotInProcess
    : (path, level) => verifySnapshotInWorker(path, level, workerUrl);
}

const verifySnapshotInWorker = Effect.fnUntraced(
  function* (
    path: string,
    level: SnapshotCheck,
    url: string,
  ): Effect.fn.Return<void, DbUnavailable> {
    yield* Effect.scoped(
      Effect.gen(function* () {
        const worker = yield* Effect.acquireRelease(
          Effect.try({
            try: () => spawnWorker(url, SNAPSHOT_INTEGRITY_WORKER),
            catch: snapshotFailure,
          }),
          (worker) => Effect.sync(() => worker.terminate()),
        );
        const check = Effect.gen(function* () {
          const workerPlatform = yield* Layer.build(
            BrowserWorker.layer(() => worker),
          );
          const protocol = yield* RpcClient.makeProtocolWorker({
            size: 1,
          }).pipe(Effect.provideContext(workerPlatform));
          const client = yield* RpcClient.make(SnapshotIntegrity, {
            disableTracing: true,
          }).pipe(Effect.provideService(RpcClient.Protocol, protocol));
          yield* client.Check({ path, check: level });
        }).pipe(
          Effect.mapError((error) => {
            if (isDbUnavailable(error)) return error;
            if (isRpcClientError(error) && "cause" in error.reason)
              return snapshotFailure(error.reason.cause ?? error);
            return snapshotFailure(error);
          }),
        );
        yield* Effect.raceFirst(workerFailure(worker), check).pipe(
          Effect.timeoutOrElse({
            duration: "60 seconds",
            orElse: () =>
              Effect.fail(
                DbUnavailable.make({
                  message: "Database snapshot verification timed out",
                }),
              ),
          }),
        );
      }),
    );
  },
  Effect.catchDefect((error) =>
    Effect.fail(
      Schema.isSchemaError(error)
        ? invalidReply()
        : snapshotFailure(
            isWorkerError(error) ? (error.reason.cause ?? error) : error,
          ),
    ),
  ),
);

function workerFailure(worker: Worker) {
  return Effect.callback<never, DbUnavailable>((resume) => {
    const onError = (event: ErrorEvent) => {
      event.preventDefault();
      fail(DbUnavailable.make({ message: event.message }));
    };
    const onMessageError = () => fail(invalidReply());
    const clear = () => {
      worker.removeEventListener("error", onError);
      worker.removeEventListener("messageerror", onMessageError);
    };
    const fail = (error: DbUnavailable) => {
      clear();
      resume(Effect.fail(error));
    };
    worker.addEventListener("error", onError);
    worker.addEventListener("messageerror", onMessageError);
    return Effect.sync(clear);
  });
}
