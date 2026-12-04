import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { describe, expect } from "vitest";

import { WorkbenchLifecycle } from "./lifecycle.ts";

describe("the Workbench lifecycle", () => {
  it.effect(
    "serializes vault saves and keeps the save in progress uninterruptible",
    () =>
      Effect.gen(function* () {
        const lifecycle = new WorkbenchLifecycle();
        const first = Promise.withResolvers<void>();
        const started = Deferred.makeUnsafe<void>();
        const calls: string[] = [];
        const one = yield* Effect.forkChild(
          lifecycle.save(async () => {
            calls.push("first-started");
            Deferred.doneUnsafe(started, Exit.void);
            await first.promise;
            calls.push("first-finished");
          }),
          { startImmediately: true },
        );
        yield* Deferred.await(started);
        const two = yield* Effect.forkChild(
          lifecycle.save(async () => {
            calls.push("second");
          }),
          { startImmediately: true },
        );
        const interruption = yield* Effect.forkChild(Fiber.interrupt(one), {
          startImmediately: true,
        });
        expect(calls).toEqual(["first-started"]);
        first.resolve();
        yield* Fiber.join(interruption);
        yield* Fiber.join(two);
        expect(calls).toEqual(["first-started", "first-finished", "second"]);
      }),
  );

  it("signals closing after shutdown starts and waits for shutdown to finish", async () => {
    const lifecycle = new WorkbenchLifecycle();
    const native = Promise.withResolvers<void>();
    const stopped = Promise.withResolvers<void>();
    const order: string[] = [];
    const closing = lifecycle
      .close(
        async () => {
          order.push("native-started");
          await native.promise;
          order.push("native-finished");
        },
        () => {
          order.push("shutdown-started");
          return stopped.promise.then(
            () => void order.push("shutdown-finished"),
          );
        },
      )
      .then(() => void order.push("closed"));
    expect(order).toEqual(["native-started"]);
    native.resolve();
    await lifecycle.closing;
    expect(order).toEqual([
      "native-started",
      "native-finished",
      "shutdown-started",
    ]);
    stopped.resolve();
    await closing;
    expect(order).toEqual([
      "native-started",
      "native-finished",
      "shutdown-started",
      "shutdown-finished",
      "closed",
    ]);
  });
});
