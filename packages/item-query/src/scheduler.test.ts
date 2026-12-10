import { describe, expect, it, vi } from "@effect/vitest";
import { Effect, Scheduler } from "effect";

import {
  ItemQueryScheduler,
  ItemQuerySliceObserver,
  messageChannelPause,
} from "./scheduler.ts";

function work(steps: number, stepMs: number, clock: { now: number }) {
  return Effect.gen(function* () {
    for (let i = 0; i < steps; i++) {
      yield* Effect.sync(() => {
        clock.now += stepMs;
      });
    }
    return steps;
  });
}

describe("ItemQueryScheduler", () => {
  it.effect("pauses a fiber when a slice has used its 8 ms time budget", () =>
    Effect.gen(function* () {
      const clock = { now: 0 };
      const slices: number[] = [];
      let sliceStart = 0;
      const hostPause = messageChannelPause();
      const scheduler = new ItemQueryScheduler({
        budgetMs: 8,
        now: () => clock.now,
        pause: (resume) => {
          slices.push(clock.now - sliceStart);
          return hostPause(() => {
            sliceStart = clock.now;
            resume();
          });
        },
      });

      const result = yield* Effect.provideService(
        work(40, 3, clock),
        Scheduler.Scheduler,
        scheduler,
      );

      expect(result).toBe(40);
      expect(slices).toEqual(Array.from({ length: 13 }, () => 9));
    }),
  );

  it.effect("runs a short query as one slice", () =>
    Effect.gen(function* () {
      const clock = { now: 0 };
      const pause = vi.fn(messageChannelPause());
      const scheduler = new ItemQueryScheduler({ now: () => clock.now, pause });

      yield* Effect.provideService(
        work(2, 1, clock),
        Scheduler.Scheduler,
        scheduler,
      );

      expect(pause).not.toHaveBeenCalled();
    }),
  );

  it.effect("pauses with a MessageChannel task by default", () =>
    Effect.gen(function* () {
      const clock = { now: 0 };
      using post = vi.spyOn(MessagePort.prototype, "postMessage");
      using immediate = vi.spyOn(globalThis, "setImmediate");
      using timeout = vi.spyOn(globalThis, "setTimeout");
      const scheduler = new ItemQueryScheduler({ now: () => clock.now });

      const result = yield* Effect.provideService(
        work(41, 3, clock),
        Scheduler.Scheduler,
        scheduler,
      );

      expect(result).toBe(41);
      expect(post).toHaveBeenCalledTimes(20);
      expect(immediate).not.toHaveBeenCalled();
      expect(timeout).not.toHaveBeenCalled();
    }),
  );

  it.effect(
    "reports each pause and each resume to the slice observer of the run",
    () =>
      Effect.gen(function* () {
        const clock = { now: 0 };
        const events: [string, number][] = [];
        const hostPause = messageChannelPause();
        const scheduler = new ItemQueryScheduler({
          budgetMs: 8,
          now: () => clock.now,
          pause: (resume) =>
            hostPause(() => {
              clock.now += 5;
              resume();
            }),
        });

        yield* work(7, 3, clock).pipe(
          Effect.provideService(ItemQuerySliceObserver, {
            paused: (at) => events.push(["paused", at]),
            resumed: (at) => events.push(["resumed", at]),
          }),
          Effect.provideService(Scheduler.Scheduler, scheduler),
        );

        expect(events).toEqual([
          ["paused", 9],
          ["resumed", 14],
          ["paused", 23],
          ["resumed", 28],
        ]);
      }),
  );

  it.effect("closes each MessageChannel it opens when no resume waits", () =>
    Effect.gen(function* () {
      const clock = { now: 0 };
      let opened = 0;
      using stubs = new DisposableStack();
      stubs.defer(() => vi.unstubAllGlobals());
      vi.stubGlobal(
        "MessageChannel",
        class extends MessageChannel {
          constructor() {
            super();
            opened += 1;
          }
        },
      );
      using close = vi.spyOn(MessagePort.prototype, "close");
      const scheduler = new ItemQueryScheduler({ now: () => clock.now });

      yield* Effect.provideService(
        work(41, 3, clock),
        Scheduler.Scheduler,
        scheduler,
      );

      expect(opened).toBe(20);
      expect(close).toHaveBeenCalledTimes(20);
    }),
  );
});
