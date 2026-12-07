import { assert, describe, it } from "@effect/vitest";
import {
  Data,
  Deferred,
  Effect,
  Fiber,
  Logger,
  Option,
  References,
  Stream,
} from "effect";

import type { Machine } from "./machine.ts";
import { Refused, run } from "./machine.ts";

type Lamp = Data.TaggedEnum<{
  Off: object;
  On: { readonly presses: number };
}>;
const Lamp = Data.taggedEnum<Lamp>();

type Switch = Data.TaggedEnum<{
  YouPress: object;
  YouUnplug: object;
}>;
const Switch = Data.taggedEnum<Switch>();

const lamp: Machine<Lamp, Switch> = {
  name: "Lamp.light",
  initial: Lamp.Off(),
  transition: (state, event) => {
    switch (event._tag) {
      case "YouPress":
        return Option.some(
          state._tag === "Off"
            ? Lamp.On({ presses: 1 })
            : Lamp.On({ presses: state.presses + 1 }),
        );
      case "YouUnplug":
        return state._tag === "On" ? Option.some(Lamp.Off()) : Option.none();
    }
  },
};

describe("the machine runner", () => {
  it.effect("starts in the initial state", () =>
    Effect.gen(function* () {
      const runner = yield* run(lamp);
      const state = yield* runner.state;
      assert.deepStrictEqual(state, Lamp.Off());
    }),
  );

  it.effect("answers an allowed event with the new state and keeps it", () =>
    Effect.gen(function* () {
      const runner = yield* run(lamp);
      const answer = yield* runner.send(Switch.YouPress());
      const state = yield* runner.state;
      assert.deepStrictEqual(answer, Lamp.On({ presses: 1 }));
      assert.deepStrictEqual(state, Lamp.On({ presses: 1 }));
    }),
  );

  it.effect(
    "answers a refused event with the state and the event, keeps the state and logs the two tags at Debug",
    () =>
      Effect.gen(function* () {
        const lines: Array<{
          readonly level: string;
          readonly message: unknown;
          readonly annotations: Readonly<Record<string, unknown>>;
        }> = [];
        const recorded = Logger.layer([
          Logger.make(({ logLevel, message, fiber }) => {
            lines.push({
              level: logLevel,
              message,
              annotations: fiber.getRef(References.CurrentLogAnnotations),
            });
          }),
        ]);
        const runner = yield* run(lamp);
        const answer = yield* runner
          .send(Switch.YouUnplug())
          .pipe(
            Effect.flip,
            Effect.provide(recorded),
            Effect.provideService(References.MinimumLogLevel, "Debug"),
          );
        const state = yield* runner.state;
        assert.deepStrictEqual(
          answer,
          Refused.make({ state: Lamp.Off(), event: Switch.YouUnplug() }),
        );
        assert.deepStrictEqual(state, Lamp.Off());
        assert.deepStrictEqual(lines, [
          {
            level: "Debug",
            message: ["Refused an event"],
            annotations: {
              machine: "Lamp.light",
              state: "Off",
              event: "YouUnplug",
            },
          },
        ]);
      }),
  );

  it.effect(
    "streams the current state, then each new state in the order of the events, and nothing for a refused event",
    () =>
      Effect.gen(function* () {
        const runner = yield* run(lamp);
        const subscribed = yield* Deferred.make<void>();
        const collected = yield* runner.changes.pipe(
          Stream.tap(() => Deferred.succeed(subscribed, undefined)),
          Stream.take(5),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Deferred.await(subscribed);
        yield* runner.send(Switch.YouPress());
        yield* runner.send(Switch.YouUnplug());
        yield* Effect.flip(runner.send(Switch.YouUnplug()));
        yield* runner.send(Switch.YouPress());
        yield* runner.send(Switch.YouPress());
        const states = yield* Fiber.join(collected);
        assert.deepStrictEqual(Array.from(states), [
          Lamp.Off(),
          Lamp.On({ presses: 1 }),
          Lamp.Off(),
          Lamp.On({ presses: 1 }),
          Lamp.On({ presses: 2 }),
        ]);
      }),
  );
});
