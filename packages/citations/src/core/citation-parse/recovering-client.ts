import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Ref,
  Schedule,
  Schema,
  Scope,
} from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { isScopeClosed } from "@zotlit/plugin-kernel/effect-scope.ts";

import type { ParseClient, ParseRequest } from "./client.ts";
import { ParseFailed, ParseWorkerDied } from "./client.ts";
import type { ParseConnection } from "./worker-host.ts";

export interface RecoveringParseClient extends ParseClient {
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

  const parse = Effect.fnUntraced(
    function* (request: ParseRequest) {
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
      const attempt = live.connection.parse(request).pipe(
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
    parse: (request) =>
      parse(request).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Citation parse abandoned").pipe(
            Effect.annotateLogs({ path: request.path, error }),
            withLogCategory("citation-parse"),
          ),
        ),
      ),
  };
});
