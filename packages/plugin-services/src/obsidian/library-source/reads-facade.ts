import type { Scope } from "effect";
import { Cause, Effect, Exit, Latch, PubSub, Schema, Stream } from "effect";
import { RpcSchema } from "effect/rpc";

import { streamOrQueue } from "@zotlit/zotero-reads/client/settle-on-stop.ts";
import type { StreamOptions } from "@zotlit/zotero-reads/client/settle-on-stop.ts";
import type {
  ChangeEvent,
  ZoteroReadsClient,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import {
  DbUnavailable,
  ReadTooLarge,
  ZoteroReads as ZoteroReadsRpc,
} from "@zotlit/zotero-reads/contract/rpc.ts";

import { ReadRefusalNotice } from "./read-feedback.ts";

export interface ReadsFacade {
  readonly client: ZoteroReadsClient;
  attach(
    client: ZoteroReadsClient,
    stopped: DbUnavailable,
    lost: Effect.Effect<void>,
  ): Effect.Effect<void, never, Scope.Scope>;
  absent(error: DbUnavailable): Effect.Effect<void>;
  restart<A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E>;
}

type ClientFailure = {
  [K in keyof ZoteroReadsClient]: ReturnType<
    ZoteroReadsClient[K]
  > extends infer R
    ? R extends Effect.Effect<unknown, infer E, unknown>
      ? E
      : R extends Stream.Stream<unknown, infer E, unknown>
        ? E
        : never
    : never;
}[keyof ZoteroReadsClient];

const answerWithoutWorker: Partial<
  Record<keyof ZoteroReadsClient, (error: DbUnavailable) => unknown>
> = {
  CancelItemQuery: () => Effect.void,
  NotifyExternalChange: () => Effect.void,
  Configure: () => Effect.void,
  Ping: () => Effect.void,
  SearchIndexStatus: (error) =>
    Effect.succeed({ _tag: "Unavailable", problem: error.message }),
};

function replayed(before: ChangeEvent, event: ChangeEvent): ChangeEvent {
  switch (event._tag) {
    case "state":
      return event;
    case "changed":
      return { _tag: "state", state: "ready", error: null };
    case "degraded":
      return {
        _tag: "state",
        state: "degraded",
        error: event.error,
        ...(event.served && { served: true }),
      };
    default:
      return before;
  }
}

export const makeReadsFacade = Effect.fnUntraced(function* (
  starting: DbUnavailable = DbUnavailable.make({
    message: "The online library is starting",
  }),
  onReadRefused?: (error: ReadTooLarge) => Effect.Effect<void>,
) {
  let current: ZoteroReadsClient | null = null;
  let error = starting;
  let state: ChangeEvent = { _tag: "state", state: "loading", error: null };
  const decided = yield* Latch.make(false);
  let held = false;
  let restarts = 0;
  const open = Effect.suspend(() => (held ? Effect.void : decided.open));
  const bus = yield* Effect.acquireRelease(
    PubSub.unbounded<ChangeEvent>(),
    (pubsub) => PubSub.shutdown(pubsub),
  );
  const publish = (event: ChangeEvent) =>
    Effect.suspend(() => {
      state = replayed(state, event);
      return PubSub.publish(bus, event);
    });

  const client: Record<string, unknown> = {};
  for (const [tag, rpc] of ZoteroReadsRpc.requests) {
    const name = tag as keyof ZoteroReadsClient;
    const stream = RpcSchema.isStreamSchema(rpc.successSchema);
    const fallback = answerWithoutWorker[name];
    const call = (payload?: object, options?: StreamOptions): unknown => {
      const target = current?.[name] as
        | ((payload?: object, options?: object) => unknown)
        | undefined;
      if (target) return target(payload, options);
      if (fallback) return fallback(error);
      if (!stream) return Effect.fail(error);
      return streamOrQueue(Stream.fail(error), options);
    };
    const explain = (error: ClientFailure) =>
      name !== "ItemQuery" &&
      name !== "QueryAnswer" &&
      Schema.is(ReadTooLarge)(error) &&
      onReadRefused
        ? Effect.flatMap(ReadRefusalNotice, (requested) =>
            requested ? onReadRefused(error) : Effect.void,
          )
        : Effect.void;
    const answer = (
      payload?: object,
      options?: StreamOptions,
    ): Effect.Effect<unknown, ClientFailure> =>
      Effect.andThen(
        decided.await,
        Effect.suspend(() => {
          if (held) return answer(payload, options);
          const asked = call(payload, options) as Effect.Effect<
            unknown,
            ClientFailure
          >;
          const begun = restarts;
          return stream
            ? asked
            : Effect.catchCause(asked, (cause) =>
                restarts === begun
                  ? Effect.failCause(cause)
                  : answer(payload, options),
              );
        }),
      );
    client[tag] = stream
      ? (payload?: object, options?: StreamOptions) =>
          streamOrQueue(
            Stream.unwrap(
              Effect.andThen(
                decided.await,
                Effect.sync(
                  () =>
                    call(payload, {
                      ...options,
                      asQueue: false,
                    }) as Stream.Stream<unknown, ClientFailure>,
                ),
              ),
            ).pipe(Stream.tapError((error) => explain(error))),
            { ...options, streamBufferSize: 0 },
          )
      : (payload?: object, options?: StreamOptions) =>
          answer(payload, options).pipe(
            Effect.tapError((error) => explain(error)),
          );
  }
  client.Changes = (_payload?: object, options?: StreamOptions) =>
    streamOrQueue(
      Stream.unwrap(
        Effect.map(PubSub.subscribe(bus), (subscription) =>
          Stream.concat(
            Stream.succeed(state),
            Stream.fromSubscription(subscription),
          ),
        ),
      ),
      options,
    );

  const absent = (next: DbUnavailable) =>
    Effect.suspend(() => {
      current = null;
      error = next;
      return Effect.andThen(
        publish({ _tag: "state", state: "degraded", error: next }),
        open,
      );
    });

  const attach = (
    next: ZoteroReadsClient,
    stopped: DbUnavailable,
    lost: Effect.Effect<void>,
  ) =>
    Effect.gen(function* () {
      let first = true;
      yield* Effect.addFinalizer(() =>
        current === next ? absent(stopped) : Effect.void,
      );
      current = next;
      yield* open;
      yield* Stream.runForEach(next.Changes(), (event) =>
        Effect.gen(function* () {
          yield* publish(event);
          if (first && event._tag === "state" && event.state === "ready")
            yield* publish({ _tag: "changed" });
          first = false;
        }),
      ).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
            ? Effect.void
            : lost,
        ),
        Effect.forkScoped({ startImmediately: true }),
      );
    });

  return {
    client: client as ZoteroReadsClient,
    attach,
    absent,
    restart: (effect) =>
      Effect.andThen(
        Effect.sync(() => {
          restarts++;
          held = true;
          decided.closeUnsafe();
        }),
        effect,
      ).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            held = false;
            return decided.open;
          }),
        ),
      ),
  } satisfies ReadsFacade;
});

export function unavailable(message: string): DbUnavailable {
  return DbUnavailable.make({ message });
}
