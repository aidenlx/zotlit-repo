import type { LogRecord } from "#kit/log.ts";
import { Effect, ManagedRuntime } from "effect";
import { expect, it, vi } from "vitest";

import { commandRunner } from "./command.ts";

import { LaunchError } from "#kit/launcher.ts";
import { layerZoteroLog, replaceLogSink } from "#kit/log.ts";

it("logs a menu command whose link Zotero cannot open", async () => {
  const records: LogRecord[] = [];
  await using runtime = ManagedRuntime.make(layerZoteroLog);
  await runtime.runPromise(Effect.void);
  using _sink = replaceLogSink((record) => void records.push(record));

  await runtime.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const run = yield* commandRunner();
        run(LaunchError.make({ cause: new Error("no handler") }));
        yield* Effect.promise(() =>
          vi.waitFor(() => expect(records).toHaveLength(1)),
        );
      }),
    ),
  );

  expect(records[0]).toMatchObject({
    level: "error",
    rawMessage: "menu command failed",
    properties: { errors: "LaunchError < Error" },
  });
});
