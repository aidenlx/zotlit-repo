import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer, Scope } from "effect";
import { TestClock } from "effect/testing";
import type { Command } from "obsidian";
import { assert, describe, expect, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import { layerDatabaseActions } from "./actions.ts";

const REFRESH_COMMAND = "refresh-zotero-data";

function layerCommand(refresh: () => ZoteroReads["Service"]["refresh"]) {
  return Effect.gen(function* () {
    const host = testPluginHost();
    const reads = stubService<ZoteroReads["Service"]>("ZoteroReads", {
      refresh: Effect.suspend(refresh),
    });

    yield* Layer.build(
      layerDatabaseActions.pipe(
        Layer.provide(
          Layer.mergeAll(
            host.layer,
            testNotifier().layer,
            Layer.succeed(ZoteroReads, reads),
          ),
        ),
      ),
    );

    const command = host.commands.get(REFRESH_COMMAND);
    assert(command, `${REFRESH_COMMAND} was not registered`);
    return { command };
  });
}

async function run(command: Command): Promise<void> {
  if (!command.callback) throw new Error("The command has no callback");
  await command.callback();
}

describe("database refresh action", () => {
  it.effect("registers the command and refreshes once when run", () =>
    Effect.gen(function* () {
      const refresh = vi.fn(() => Effect.void);
      const { command } = yield* layerCommand(refresh);

      expect(command.id).toBe(REFRESH_COMMAND);
      expect(refresh).not.toHaveBeenCalled();
      yield* Effect.promise(() => run(command));
      expect(refresh).toHaveBeenCalledOnce();
    }),
  );

  it.effect("swallows DbUnavailable", () =>
    Effect.gen(function* () {
      const refresh = vi.fn(() =>
        Effect.fail(DbUnavailable.make({ message: "database unavailable" })),
      );
      const { command } = yield* layerCommand(refresh);

      yield* Effect.promise(() => run(command));
      expect(refresh).toHaveBeenCalledOnce();
    }),
  );

  it.effect("swallows an interrupted refresh", () =>
    Effect.gen(function* () {
      const refresh = vi.fn(() => Effect.interrupt);
      const { command } = yield* layerCommand(refresh);

      yield* Effect.promise(() => run(command));
      expect(refresh).toHaveBeenCalledOnce();
    }),
  );

  it.effect("rethrows any other error", () =>
    Effect.gen(function* () {
      const failure = new Error("refresh failed");
      const { command } = yield* layerCommand(() =>
        cannotFail("The test makes the refresh crash", failure),
      );

      const error = yield* Effect.promise(() =>
        run(command).then(
          () => null,
          (error: unknown) => error,
        ),
      );
      expect((error as Error).cause).toBe(failure);
    }),
  );

  it.effect("settles the command once a slow refresh ends", () =>
    Effect.gen(function* () {
      const done = yield* Deferred.make<void>();
      const { command } = yield* layerCommand(() => Deferred.await(done));

      const running = yield* Effect.promise(() => run(command)).pipe(
        Effect.forkChild,
      );
      yield* TestClock.adjust("1 second");
      expect(running.pollUnsafe()).toBeUndefined();
      yield* Deferred.succeed(done, undefined);
      yield* Fiber.join(running);
    }),
  );

  it.effect("stops a pending refresh at unload and ends quietly", () =>
    Effect.gen(function* () {
      const never = yield* Deferred.make<void>();
      const entered = yield* Deferred.make<void>();
      const scope = yield* Scope.make();
      const { command } = yield* layerCommand(() =>
        Effect.andThen(
          Deferred.succeed(entered, undefined),
          Deferred.await(never),
        ),
      ).pipe(Scope.provide(scope));

      const running = run(command);
      yield* Deferred.await(entered);
      yield* Scope.close(scope, Exit.void);

      yield* Effect.promise(() => running);
    }),
  );
});
