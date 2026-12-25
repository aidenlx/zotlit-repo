import type { SearchIndexState } from "#contract/rpc.ts";
import type { ItemSearch } from "#worker/item-search.ts";
import { Effect, Fiber, Stream } from "effect";

const reached = (
  search: ItemSearch["Service"],
  done: (state: SearchIndexState) => boolean,
) =>
  Effect.gen(function* () {
    const ended = yield* search.changes!.pipe(
      Stream.filter((event) => event._tag === "search-index" && done(event.state)),
      Stream.runHead,
      Effect.forkChild({ startImmediately: true }),
    );
    const now = yield* search.status;
    if (done(now)) return yield* Fiber.interrupt(ended);
    yield* Fiber.join(ended);
  });

export const searchIndexSettled = (search: ItemSearch["Service"]) =>
  reached(search, (state) => state._tag !== "Building");

export const searchIndexCurrent = (search: ItemSearch["Service"]) =>
  reached(
    search,
    (state) =>
      state._tag !== "Building" && !(state._tag === "Ready" && state.updating),
  );
