import { Effect } from "effect";

export const program = Effect.gen(function* () {
  Effect.log("floating");
  yield* Effect.promise(() => fetch("https://example.org"));
});
