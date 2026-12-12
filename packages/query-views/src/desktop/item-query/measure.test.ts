import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { fakeCliHost } from "@zotlit/obsidian-kit/__fixtures__/cli-host.ts";
import type { CliCommandHandler } from "@zotlit/obsidian-kit/cli-command.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { QUERY_MEASURE_COMMAND, registerQueryMeasureCli } from "./measure.ts";

function measureHandler(): CliCommandHandler {
  const { host, command } = fakeCliHost();
  registerQueryMeasureCli(host, {
    measure: () =>
      cannotFail(
        "The test rejects the parameters before the run starts",
        new Error("the run started."),
      ),
  });
  return command(QUERY_MEASURE_COMMAND).handler;
}

const rejection = (params: Record<string, string>) =>
  Effect.flip(measureHandler()(cliInput(params))).pipe(
    Effect.map((error) => {
      expect(error).toBeInstanceOf(TypeError);
      return error.message;
    }),
  );

describe("zotlit:query-measure cancelAfterMs", () => {
  it.effect.each(["abc", "-5", "1e999", "NaN"])(
    "rejects %j before the run starts",
    (cancelAfterMs) =>
      Effect.gen(function* () {
        const rejectionResult = yield* rejection({ cancelAfterMs });
        expect(rejectionResult).toContain(
          `cancelAfterMs '${cancelAfterMs}' is not a time in milliseconds: use a number from 0.`,
        );
      }),
  );
});

describe("zotlit:query-measure heap", () => {
  it.effect("rejects a value before the run starts", () =>
    Effect.gen(function* () {
      const rejectionResult = yield* rejection({ heap: "garbage" });
      expect(rejectionResult).toContain(
        "heap is a switch: name it alone, as heap.",
      );
    }),
  );
});

describe("zotlit:query-measure parameters", () => {
  it.effect.each<[Record<string, string>, string]>([
    [{ cancelAfterMs: "" }, "cancelAfterMs requires a value."],
    [{ "--heap": "true" }, "Parameter '--heap' is not valid: use heap."],
    [
      { "--cancelAfterMs": "10" },
      "Parameter '--cancelAfterMs' is not valid: use cancelAfterMs=<value>.",
    ],
    [{ limit: "0" }, "limit '0' is not a positive integer"],
    [{ colour: "red" }, "Unknown parameter 'colour'"],
  ])("rejects %j before the run starts", ([params, message]) =>
    Effect.gen(function* () {
      const rejectionResult = yield* rejection(params);
      expect(rejectionResult).toContain(message);
    }),
  );
});
