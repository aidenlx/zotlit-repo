import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit } from "effect";

import { cannotFail } from "./cannot-fail.ts";

describe("cannotFail", () => {
  it.effect("answers the value of an Effect that succeeds", () =>
    Effect.gen(function* () {
      const answer = yield* Effect.succeed(1).pipe(
        cannotFail("a constant cannot fail"),
      );

      expect(answer).toBe(1);
    }),
  );

  it.effect("turns a failure into a defect that names the reason", () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Effect.fail("broken").pipe(
          cannotFail("encoding plain data to JSON cannot fail"),
        ),
      );

      expect(Exit.isFailure(exit)).toBe(true);
      if (!Exit.isFailure(exit)) return;
      const defect = Cause.squash(exit.cause);
      expect(defect).toBeInstanceOf(Error);
      expect((defect as Error).message).toBe(
        "encoding plain data to JSON cannot fail",
      );
      expect((defect as Error).cause).toBe("broken");
      expect(Cause.hasFails(exit.cause)).toBe(false);
    }),
  );

  it.effect(
    "makes the failure that cannot happen a defect that names the reason",
    () =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          cannotFail("a chunk holds at most 500 Items", "too many Items"),
        );

        expect(Exit.isFailure(exit)).toBe(true);
        if (!Exit.isFailure(exit)) return;
        const defect = Cause.squash(exit.cause) as Error;
        expect(defect.message).toBe("a chunk holds at most 500 Items");
        expect(defect.cause).toBe("too many Items");
        expect(Cause.hasFails(exit.cause)).toBe(false);
      }),
  );
});
