import type { ItemSearch } from "#worker/item-search.ts";
import { Effect, Fiber, Stream } from "effect";

export const searchIndexSettled = (search: ItemSearch["Service"]) =>
  Effect.gen(function* () {
    const ended = yield* search.changes!.pipe(
      Stream.filter((event) => event.state._tag !== "Building"),
      Stream.runHead,
      Effect.forkChild({ startImmediately: true }),
    );
    if ((yield* search.status)._tag !== "Building")
      return yield* Fiber.interrupt(ended);
    yield* Fiber.join(ended);
  });
