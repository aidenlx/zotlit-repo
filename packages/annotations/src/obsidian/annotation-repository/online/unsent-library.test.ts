import type {
  OpenOutcome,
  OpenTarget,
} from "#obsidian/attachment-open/open-target.ts";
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
import { TargetOpener } from "#obsidian/attachment-open/open-target.ts";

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
  opened: OpenTarget[] = [],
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
          online.reads,
          Layer.mock(TargetOpener)({
            open: (target) =>
              Effect.sync((): OpenOutcome => {
                opened.push(target);
                return { kind: "reader" };
              }),
          }),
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
  "names the paper of an annotation that waits for a decision, and opens it there",
  () =>
    Effect.gen(function* () {
      const online = yield* onlineRepository();
      yield* online.service.hold(["RGRPDF24"]);
      yield* online.service.read("RGRPDF24");
      yield* online.service.editTextField("comment", "C94NJNYG");
      yield* online.sync(
        6,
        `insert into itemTypes (itemTypeID, typeName) values (1, 'journalArticle');
         insert into fieldsCombined (fieldID, fieldName, custom) values (110, 'title', 0);
         insert into itemDataValues (valueID, value) values (901, 'Ten Simple Rules');
         insert into itemData (itemID, fieldID, valueID) values (46, 110, 901);
         update itemAnnotations set comment = 'computer' where itemID = 52;
         update items set version = 6 where itemID = 52;`,
      );
      yield* online.service.editTextField("comment", "C94NJNYG", "mine");
      yield* online.service.submitTextField("comment", "C94NJNYG");

      const opened: OpenTarget[] = [];
      const { changes, open } = yield* libraryOf(online, KNOWN, opened);
      const [state] = yield* Stream.runCollect(Stream.take(changes, 1));
      (yield* expected(Effect.succeed(state?.toDecide))).toEqual([
        {
          title: "Ten Simple Rules",
          attachmentKey: "RGRPDF24",
          annotationKey: "C94NJNYG",
        },
      ]);
      yield* open(state!.toDecide[0]!);
      (yield* expected(Effect.succeed(opened))).toMatchObject([
        { attachmentKey: "RGRPDF24", annotationKey: "C94NJNYG" },
      ]);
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
