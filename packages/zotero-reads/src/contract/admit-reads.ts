import type { ClientFailure, ZoteroReadsClient } from "#contract/rpc.ts";
import type { Queue } from "effect";
import { Deferred, Effect, Pull, Schema, Semaphore, Stream } from "effect";
import { RpcSchema } from "effect/rpc";

import type { Item } from "@zotlit/db";
import {
  payloadMemoryBytes,
  onlineReadLimits,
} from "@zotlit/shared/worker-memory";

import { cancelledItemQuery } from "#contract/item-query.ts";
import { DbUnavailable, ReadTooLarge, ZoteroReads } from "#contract/rpc.ts";

interface StreamOptions {
  readonly asQueue?: boolean;
  readonly streamBufferSize?: number;
}

const isReadTooLarge = Schema.is(ReadTooLarge);

const unitBytes = 64 * 1024;
const controls = new Set([
  "Changes",
  "Snapshot",
  "CancelItemQuery",
  "Refresh",
  "NotifyExternalChange",
  "Configure",
  "Ping",
]);

export function admitReads<Client extends ZoteroReadsClient>(
  client: Client,
): Client {
  const capacity = onlineReadLimits.requestBytes / unitBytes;
  const permits = Semaphore.makeUnsafe(capacity);
  const admitted = { ...client };
  const methods = admitted as Record<string, unknown>;
  const raw = (tag: string, payload: unknown, options?: unknown): unknown => {
    const method: unknown = Reflect.get(client, tag);
    if (typeof method !== "function")
      throw new TypeError(`${tag} is not a function`);
    return Reflect.apply(method, client, [payload, options]);
  };
  const collectors = Semaphore.makeUnsafe(1);
  let waitingBytes = 0;
  const charge = <A, E, R>(bytes: number, use: () => Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.suspend(() => {
        if (bytes > onlineReadLimits.requestBytes)
          return Effect.fail(ReadTooLarge.make({ reason: "request" }));
        if (bytes + waitingBytes > onlineReadLimits.requestBytes)
          return Effect.fail(ReadTooLarge.make({ reason: "queue" }));
        waitingBytes += bytes;
        return Effect.void;
      }),
      use,
      () =>
        Effect.sync(() => {
          waitingBytes -= bytes;
        }),
    );
  const requestCost = (payload: unknown) =>
    2048 + payloadMemoryBytes(payload, capacity * unitBytes);
  const reserve = (payload: unknown, responseUnits: number) =>
    Effect.suspend(() => {
      const bytes = requestCost(payload);
      const units = Math.min(
        capacity,
        Math.max(responseUnits, Math.ceil(bytes / unitBytes)),
      );
      return charge(bytes, () => permits.takeScoped(units));
    });
  for (const [tag, rpc] of ZoteroReads.requests) {
    if (controls.has(tag) || tag === "ItemQuery") continue;
    if (RpcSchema.isStreamSchema(rpc.successSchema)) {
      methods[tag] = (payload: unknown, options?: StreamOptions) => {
        const open = Effect.gen(function* () {
          yield* reserve(payload, Math.max(16, Math.ceil(capacity / 4)));
          return yield* raw(tag, payload, {
            ...options,
            asQueue: true,
            streamBufferSize: 0,
          }) as Effect.Effect<
            Queue.Dequeue<unknown, never>,
            ClientFailure<Client>
          >;
        });
        const stream = Stream.unwrap(
          Effect.map(open, (queue) => Stream.fromQueue(queue)),
        );
        return options?.asQueue
          ? Stream.toQueue(stream, { capacity: 0 })
          : stream;
      };
    } else {
      methods[tag] = (payload: unknown, options?: object) =>
        Effect.scoped(
          Effect.gen(function* () {
            yield* reserve(payload, Math.max(16, Math.ceil(capacity / 2)));
            return yield* raw(tag, payload, options) as Effect.Effect<
              unknown,
              ClientFailure<Client>
            >;
          }),
        );
    }
  }
  const queries = new Map<string, Deferred.Deferred<void>>();
  const responseUnits = Math.min(
    capacity,
    Math.max(16, Math.ceil(capacity / 2)),
  );
  methods.ItemQuery = (
    payload: Parameters<typeof client.ItemQuery>[0],
    options?: { discard?: boolean },
  ) =>
    Effect.suspend(() =>
      charge(requestCost(payload), () => {
        const { id } = payload.job;
        const stop = Deferred.makeUnsafe<void>();
        const previous = queries.get(id);
        if (previous) Deferred.doneUnsafe(previous, Effect.void);
        queries.set(id, stop);
        const reply = Effect.suspend(() =>
          client.ItemQuery(payload, options),
        ).pipe(permits.withPermits(responseUnits));
        const cancelled = Deferred.await(stop).pipe(
          Effect.as(
            options?.discard ? undefined : cancelledItemQuery(payload.job),
          ),
        );
        return Effect.raceFirst(reply, cancelled).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (queries.get(id) === stop) queries.delete(id);
            }),
          ),
        );
      }),
    );
  methods.CancelItemQuery = (
    payload: Parameters<typeof client.CancelItemQuery>[0],
    options?: { discard?: boolean },
  ) =>
    Effect.suspend(() => {
      const stop = queries.get(payload.id);
      if (stop) Deferred.doneUnsafe(stop, Effect.void);
      return client.CancelItemQuery(payload, options);
    });
  const page = admitted.ItemsByIndexedKeys;
  const maxKeys = onlineReadLimits.hydrationKeys;
  methods.ItemsByIndexedKeys = (
    payload: Parameters<typeof page>[0],
    options?: { discard?: boolean },
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        let width = maxKeys;
        if (payload.indexedKeys.length <= width) {
          const first = yield* Effect.result(page(payload, options));
          if (first._tag === "Success") return first.success;
          const error = first.failure;
          if (
            !(
              isReadTooLarge(error) &&
              error.maximumItemKeys != null &&
              error.maximumItemKeys !== 0
            )
          )
            return yield* error;
          width = error.maximumItemKeys;
        }
        const requestBytes =
          2048 + payloadMemoryBytes(payload, onlineReadLimits.requestBytes);
        yield* charge(requestBytes, () => collectors.takeScoped(1));
        let snapshot = payload.snapshot;
        if (snapshot === undefined) {
          const pull = yield* Stream.toPull(client.Snapshot());
          const [id] = yield* pull.pipe(
            Pull.catchDone(() =>
              Effect.fail(
                DbUnavailable.make({ message: "The Snapshot ended unopened" }),
              ),
            ),
          );
          snapshot = id;
        }
        const found = new Set<string>();
        let retained = 0;
        for (let i = 0; i < payload.indexedKeys.length; i += maxKeys) {
          const sizes = yield* admitted.ItemHydrationSizes({
            snapshot,
            indexedKeys: payload.indexedKeys.slice(i, i + maxKeys),
          });
          for (const [key, bytes] of sizes) {
            if (found.has(key)) continue;
            retained +=
              64 +
              payloadMemoryBytes(key, onlineReadLimits.requestBytes) +
              Math.ceil(bytes / 4);
            if (retained > onlineReadLimits.hydrationBytes)
              return yield* ReadTooLarge.make({ reason: "request" });
            found.add(key);
          }
        }
        const result = new Map<string, Item>();
        const wanted = Array.from(found);
        for (let i = 0; i < wanted.length;) {
          const keys = wanted.slice(i, i + width);
          const answer = yield* Effect.result(
            page({ snapshot, indexedKeys: keys }, options),
          );
          if (answer._tag === "Failure") {
            const error = answer.failure;
            if (
              isReadTooLarge(error) &&
              error.maximumItemKeys !== undefined &&
              error.maximumItemKeys !== 0 &&
              error.maximumItemKeys < width
            ) {
              width = error.maximumItemKeys;
              continue;
            }
            return yield* error;
          }
          i += keys.length;
          if (!answer.success) continue;
          for (const [key, item] of answer.success) result.set(key, item);
        }
        return options?.discard ? undefined : result;
      }),
    );
  return admitted;
}
