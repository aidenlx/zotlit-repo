import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Ref,
  Schedule,
  Schema,
  Scope,
  SubscriptionRef,
} from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { isScopeClosed } from "@zotlit/plugin-kernel/effect-scope.ts";

import type { CitationParseClient, ParseError } from "./client.ts";
import { ParseFailed, ParseSuperseded, ParseWorkerDied } from "./client.ts";
import type { ParseConnection } from "./worker-host.ts";

export interface RecoveringParseClient extends CitationParseClient {
  readonly start: Effect.Effect<void>;
}

export const makeRecoveringParseClient = Effect.fnUntraced(function* (
  connect: Effect.Effect<ParseConnection, ParseWorkerDied, Scope.Scope>,
): Effect.fn.Return<RecoveringParseClient, never, Scope.Scope> {
  const lifetimeScope = yield* Effect.scope;
  type Live = {
    readonly connection: ParseConnection;
    readonly replaced: Deferred.Deferred<void>;
    readonly scope: Scope.Closeable;
  };
  const available = yield* Ref.make(Deferred.makeUnsafe<Live>());
  const started = yield* Ref.make(false);
  const connected = yield* SubscriptionRef.make(0);

  const serve = Effect.gen(function* () {
    const attemptScope = yield* Scope.Scope;
    const connectionScope = yield* Scope.fork(attemptScope);
    const connection = yield* Scope.provide(connect, connectionScope);
    const replaced = yield* Deferred.make<void>();
    const availableValue = yield* Ref.get(available);
    yield* Deferred.succeed(availableValue, {
      connection,
      replaced,
      scope: connectionScope,
    });
    yield* SubscriptionRef.update(connected, (count) => count + 1);
    const death = yield* connection.died;
    yield* Ref.set(available, Deferred.makeUnsafe<Live>());
    yield* Deferred.succeed(replaced, undefined);
    yield* Scope.close(connectionScope, Exit.void);
    return yield* death;
  }).pipe(
    Effect.scoped,
    Effect.tapError((error) =>
      Effect.logWarning("Parse worker stopped; restarting").pipe(
        Effect.annotateLogs({ error }),
        withLogCategory("citation-parse"),
      ),
    ),
  );

  const run = Effect.fnUntraced(
    function* <A>(
      call: (connection: ParseConnection) => Effect.Effect<A, ParseError>,
    ) {
      if (isScopeClosed(lifetimeScope)) {
        return yield* ParseFailed.make({
          message: "Parse worker unavailable",
        });
      }
      const availableValue = yield* Ref.get(available);
      const live = yield* Deferred.await(availableValue).pipe(
        Effect.timeoutOrElse({
          duration: "15 seconds",
          orElse: () =>
            Effect.fail(
              ParseFailed.make({ message: "Parse worker unavailable" }),
            ),
        }),
      );
      const attempt = call(live.connection).pipe(
        Effect.timeoutOrElse({
          duration: "15 seconds",
          orElse: () =>
            Scope.close(live.scope, Exit.void).pipe(
              Effect.andThen(Deferred.await(live.replaced)),
              Effect.andThen(
                Effect.fail(
                  ParseFailed.make({ message: "Citation parse timed out" }),
                ),
              ),
            ),
        }),
        Effect.catchTag("ParseWorkerDied", (error) =>
          Effect.andThen(Deferred.await(live.replaced), Effect.fail(error)),
        ),
      );
      const fiber = yield* attempt.pipe(
        Effect.forkIn(lifetimeScope, { startImmediately: true }),
      );
      return yield* Fiber.join(fiber);
    },
    Effect.retry({
      times: 2,
      while: (error) => Schema.is(ParseWorkerDied)(error),
    }),
  );

  return {
    start: Effect.gen(function* () {
      if (isScopeClosed(lifetimeScope)) return;
      if (yield* Ref.getAndSet(started, true)) return;
      yield* serve.pipe(
        Effect.retry(
          Schedule.min([
            Schedule.exponential("100 millis"),
            Schedule.spaced("5 seconds"),
          ]),
        ),
        Effect.forkIn(lifetimeScope, { startImmediately: true }),
      );
    }).pipe(Effect.withSpan("RecoveringParseClient.start")),
    connections: SubscriptionRef.changes(connected),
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
