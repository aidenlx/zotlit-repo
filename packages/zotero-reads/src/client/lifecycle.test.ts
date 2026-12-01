import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { expect } from "vitest";

import { layerZoteroReads, ZoteroReads } from "./service.ts";

import { inProcessClient, memoryOpener } from "#__fixtures__/in-process.ts";
import { layerRcRef } from "#worker/connection.ts";

it.effect("publishes the first database connection through state", () =>
  Effect.gen(function* () {
    const { open } = memoryOpener(
      () =>
        "insert into libraries (libraryID, type, version) values (1, 'user', 7);",
    );
    const context = yield* Layer.build(
      layerZoteroReads(inProcessClient(layerRcRef(open))),
    );
    const service = Context.get(context, ZoteroReads);
    yield* Stream.runHead(
      Stream.filter(service.changes, (state) => state.state === "ready"),
    );
    const libraries = yield* service.reads.Libraries({});
    expect(libraries).toMatchObject([{ version: 7 }]);
  }),
);

it.effect(
  "builds from the loading seed while the first database read is stalled",
  () =>
    Effect.gen(function* () {
      const { open } = memoryOpener(() => "");
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const client = Effect.map(
        inProcessClient(layerRcRef(open)),
        (client) => ({
          ...client,
          Libraries: ((...args: Parameters<typeof client.Libraries>) =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(client.Libraries(...args)),
            )) as typeof client.Libraries,
        }),
      );
      let initialState: string | undefined;
      const opening = yield* Layer.build(layerZoteroReads(client)).pipe(
        Effect.tap((context) =>
          Effect.gen(function* () {
            initialState = (yield* Context.get(context, ZoteroReads).current)
              .state;
          }),
        ),
        Effect.forkChild,
      );
      yield* Deferred.await(started);
      const openingResult = yield* Fiber.join(opening);
      const service = Context.get(openingResult, ZoteroReads);
      expect(initialState).toBe("loading");
      yield* Deferred.succeed(release, undefined);
      yield* Stream.runHead(
        Stream.filter(service.changes, (state) => state.state === "ready"),
      );
    }),
);
