import { it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";

import type { EditAccess } from "@zotlit/plugin-services/obsidian/library-source/online-access.ts";
import { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";

import { UnsentSender } from "./sender.ts";
import { UnsentAnnotations } from "./unsent-annotations.ts";
import { layerUnsentLibrary } from "./unsent-library.ts";

import {
  deviceDisk,
  expected,
  onlineRepository,
  USER_ID,
} from "#__fixtures__/online-annotations.ts";

const KNOWN: EditAccess = {
  kind: "known",
  access: { userID: USER_ID, library: null, groups: {} },
};

const READ_ONLY: EditAccess = {
  kind: "known",
  access: {
    userID: USER_ID,
    library: { access: "no-permission", notes: false },
    groups: {},
  },
};

const libraryOf = (
  online: Effect.Success<ReturnType<typeof onlineRepository>>,
  access: EditAccess,
) =>
  UnsentLibrary.pipe(
    Effect.map((library) => Option.getOrThrow(library)),
    Effect.provide(
      layerUnsentLibrary({
        access: Effect.succeed(access),
        accessChanges: Stream.empty,
      }).pipe(
        Layer.provide([
          Layer.succeed(UnsentAnnotations, online.unsent),
          Layer.succeed(UnsentSender, online.sender),
        ]),
      ),
    ),
  );

const leftOf = (...args: Parameters<typeof libraryOf>) =>
  Effect.flatMap(libraryOf(...args), ({ left }) => left);

it.effect("tells how many changes wait for permission", () =>
  Effect.gen(function* () {
    const online = yield* onlineRepository();
    yield* online.service.hold(["RGRPDF24"]);
    yield* online.service.read("RGRPDF24");
    yield* online.service.patchComment("C94NJNYG", "mine");
    const { changes, left } = yield* libraryOf(online, READ_ONLY);
    const [state] = yield* Stream.runCollect(Stream.take(changes, 1));
    (yield* expected(Effect.succeed(state))).toMatchObject({
      summary: { waiting: 0, notAllowed: 1 },
    });
    (yield* expected(left)).toMatchObject({ count: 1 });
  }),
);

it.effect(
  "counts and removes the changes of the known account, and does not take an unknown number for 0",
  () =>
    Effect.gen(function* () {
      const online = yield* onlineRepository();
      (yield* expected(leftOf(online, { kind: "unknown" }))).toMatchObject({
        count: 0,
      });
      yield* online.service.hold(["RGRPDF24"]);
      yield* online.service.read("RGRPDF24");
      yield* online.service.patchComment("C94NJNYG", "mine");

      (yield* expected(leftOf(online, { kind: "unknown" }))).toBeNull();
      const left = yield* leftOf(online, KNOWN);
      (yield* expected(Effect.succeed(left))).toMatchObject({ count: 1 });
      yield* left!.remove;
      (yield* expected(Effect.sync(online.disk.records))).toEqual([]);

      const disk = {
        ...deviceDisk(),
        open: async () => {
          throw new DOMException("The store does not open");
        },
      };
      const closed = yield* onlineRepository({ disk });
      (yield* expected(leftOf(closed, KNOWN))).toBeNull();
    }),
);
