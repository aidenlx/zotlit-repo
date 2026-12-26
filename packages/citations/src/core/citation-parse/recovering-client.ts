import {
  Effect,
  Exit,
  Fiber,
  Option,
  Schedule,
  Schema,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";

import type {
  CitationParseClient,
  ParseError,
  ParseWorkerDied,
  ParseWorkerState,
} from "./client.ts";
import {
  ParseFailed,
  ParseSuperseded,
  ParseWorkerUnavailable,
} from "./client.ts";
import type { ParseConnection } from "./worker-host.ts";

export interface RecoveringParseClient extends CitationParseClient {
  readonly start: Effect.Effect<void>;
}

interface Live {
  readonly state: "live";
  readonly connection: ParseConnection;
  readonly scope: Scope.Closeable;
}

type WorkerState = Exclude<ParseWorkerState, { readonly state: "live" }> | Live;

const shownState = (now: WorkerState): ParseWorkerState =>
  now.state === "live" ? { state: "live" } : now;

export const makeRecoveringParseClient = Effect.fnUntraced(function* (
  connect: (
    waiting: (reason: PackBinaryRefusal) => Effect.Effect<void>,
  ) => Effect.Effect<ParseConnection, ParseWorkerDied, Scope.Scope>,
): Effect.fn.Return<RecoveringParseClient, never, Scope.Scope> {
  const lifetimeScope = yield* Effect.scope;
  const worker = yield* SubscriptionRef.make<WorkerState>({ state: "stopped" });
  yield* Effect.addFinalizer(() =>
    SubscriptionRef.set(worker, { state: "closed" }),
  );

  const serve = Effect.gen(function* () {
    const attemptScope = yield* Scope.Scope;
    const scope = yield* Scope.fork(attemptScope);
    const connection = yield* Scope.provide(
      connect((reason) =>
        SubscriptionRef.set(worker, { state: "waiting-for-pack", reason }),
      ),
      scope,
    );
    yield* SubscriptionRef.set(worker, { state: "live", connection, scope });
    return yield* yield* connection.died;
  }).pipe(
    Effect.tapError((error) =>
      SubscriptionRef.set(worker, { state: "restarting" }).pipe(
        Effect.andThen(Effect.logWarning("Parse worker stopped; restarting")),
        Effect.annotateLogs({ error }),
        withLogCategory("citation-parse"),
      ),
    ),
    Effect.scoped,
  );

  const unavailable = (message: string) =>
    Effect.fail(ParseWorkerUnavailable.make({ message }));

  const liveOtherThan = (
    dead: Live | null,
  ): Effect.Effect<Live, ParseWorkerUnavailable> =>
    Effect.suspend(() => {
      const now = SubscriptionRef.getUnsafe(worker);
      if (now.state === "live" && now !== dead) return Effect.succeed(now);
      return SubscriptionRef.changes(worker).pipe(
        Stream.filter((next) =>
          next.state === "live"
            ? next !== dead
            : next.state === "waiting-for-pack" || next.state === "closed",
        ),
        Stream.runHead,
        Effect.flatMap((found) => {
          const next = Option.getOrNull(found);
          if (next?.state === "live") return Effect.succeed(next);
          return unavailable(
            next?.state === "waiting-for-pack"
              ? `The Resource Pack gave no parse worker: ${next.reason.kind}`
              : "Parse worker unavailable",
          );
        }),
        Effect.timeoutOrElse({
          duration: "15 seconds",
          orElse: () => unavailable("Parse worker unavailable"),
        }),
      );
    });

  const runOn = Effect.fnUntraced(function* <A>(
    dead: Live | null,
    call: (connection: ParseConnection) => Effect.Effect<A, ParseError>,
    retries: number,
  ): Effect.fn.Return<A, ParseError> {
    const live = yield* liveOtherThan(dead);
    const fiber = yield* call(live.connection).pipe(
      Effect.timeoutOrElse({
        duration: "15 seconds",
        orElse: () =>
          Scope.close(live.scope, Exit.void).pipe(
            Effect.andThen(
              Effect.fail(
                ParseFailed.make({ message: "Citation parse timed out" }),
              ),
            ),
          ),
      }),
      Effect.forkIn(lifetimeScope, { startImmediately: true }),
    );
    return yield* Fiber.join(fiber).pipe(
      Effect.catchTag("ParseWorkerDied", (error) =>
        retries > 0 ? runOn(live, call, retries - 1) : Effect.fail(error),
      ),
    );
  });

  const run = <A>(
    call: (connection: ParseConnection) => Effect.Effect<A, ParseError>,
  ) => runOn(null, call, 2);

  return {
    start: Effect.suspend(() =>
      SubscriptionRef.getUnsafe(worker).state === "stopped"
        ? SubscriptionRef.set(worker, { state: "connecting" }).pipe(
            Effect.andThen(
              serve.pipe(
                Effect.retry(
                  Schedule.min([
                    Schedule.exponential("100 millis"),
                    Schedule.spaced("5 seconds"),
                  ]),
                ),
                Effect.forkIn(lifetimeScope, { startImmediately: true }),
              ),
            ),
            Effect.asVoid,
          )
        : Effect.void,
    ).pipe(Effect.withSpan("RecoveringParseClient.start")),
    state: Effect.map(SubscriptionRef.get(worker), (now) => shownState(now)),
    states: Stream.map(SubscriptionRef.changes(worker), (now) =>
      shownState(now),
    ),
    index: (appId, request) =>
      run((connection) => connection.index(appId, request)),
    restore: (appId) => run((connection) => connection.restore(appId)),
    records: (appId, paths) =>
      run((connection) => connection.records(appId, paths)),
    document: (appId, path) =>
      run((connection) => connection.document(appId, path)),
    move: (appId, oldPath, path) =>
      run((connection) => connection.move(appId, oldPath, path)),
    drop: (appId, path) => run((connection) => connection.drop(appId, path)),
    clear: (appId) => run((connection) => connection.clear(appId)),
    parse: (request, isCurrent) =>
      run((connection) => connection.parse(request, isCurrent)).pipe(
        Effect.tapError((error) =>
          Schema.is(ParseSuperseded)(error)
            ? Effect.void
            : Effect.logWarning("Citation parse abandoned").pipe(
                Effect.annotateLogs({ path: request.path, error }),
                withLogCategory("citation-parse"),
              ),
        ),
      ),
  };
});
