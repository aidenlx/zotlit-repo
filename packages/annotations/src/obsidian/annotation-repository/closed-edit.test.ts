import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe } from "vitest";

import { libraryReadOnly } from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__/zotero-local-api.ts";

import {
  DRAFT,
  scopedStack,
  writable,
  zoteroLibrary,
} from "#__fixtures__/annotation-repository.ts";
import {
  expected,
  onlineRepository,
  WRITE_ALL,
} from "#__fixtures__/online-annotations.ts";
import { randomAnnotationKey } from "#core/unsent-annotation/new-key.ts";

const computer = Effect.gen(function* () {
  const zotero = zoteroLibrary();
  const stack = yield* scopedStack;
  const desktop = yield* Effect.promise(() => writable(stack, zotero.answers));
  return {
    ...desktop,
    mark: "PUPR5FG5",
    pdf: "RGRPDF24",
    disconnect: () => zotero.quit(),
    refuse: () => zotero.answerNextWrite(() => libraryReadOnly()),
    seconds: (count: number) => desktop.adjustLayerClock(`${count} seconds`),
  };
});

const online = Effect.gen(function* () {
  const library = yield* onlineRepository({ sends: true });
  const { service, zotero } = library;
  yield* service.hold(["RGRPDF24"]);
  yield* service.read("RGRPDF24");
  return {
    ...library,
    mark: "C94NJNYG",
    pdf: "RGRPDF24",
    disconnect: () => {
      zotero.network.connected = false;
    },
    refuse: () =>
      zotero.give({ ...WRITE_ALL, user: { library: true, write: false } }),
    seconds: (count: number) => TestClock.adjust(`${count} seconds`),
  };
});

describe.each([
  ["computer", computer],
  ["online library", online],
])("a closed comment field on the %s", (_name, open) => {
  it.effect("is saved when Zotero has its words", () =>
    Effect.gen(function* () {
      const { service, mark, seconds } = yield* open;
      yield* service.editTextField("comment", mark, "Saved words");
      yield* service.annotationState(mark).pipe(
        Effect.tap(() => seconds(1)),
        Effect.repeat({ until: ({ unsent }) => unsent === null, times: 10 }),
      );

      (yield* expected(service.closeEditor("comment", mark))).toEqual({
        kind: "saved",
      });
      (yield* expected(service.textDraftFor("comment", mark))).toBeNull();
    }),
  );

  it.effect("waits with all of its words while Zotero is away", () =>
    Effect.gen(function* () {
      const { service, mark, disconnect, seconds } = yield* open;
      yield* service.editTextField("comment", mark, "First words");
      disconnect();
      yield* seconds(2);
      yield* service.editTextField("comment", mark, "First words and more");

      (yield* expected(service.closeEditor("comment", mark))).toMatchObject({
        kind: "waiting",
        text: "First words and more",
        status: { kind: "waiting" },
      });
      (yield* expected(service.textDraftFor("comment", mark))).toBeNull();
    }),
  );

  it.effect("tells why Zotero refused its words", () =>
    Effect.gen(function* () {
      const { service, mark, refuse, seconds } = yield* open;
      refuse();
      yield* service.editTextField("comment", mark, "Refused words");
      yield* service.annotationState(mark).pipe(
        Effect.tap(() => seconds(1)),
        Effect.repeat({
          until: ({ unsent }) => unsent?.kind === "refused",
          times: 10,
        }),
      );

      (yield* expected(service.closeEditor("comment", mark))).toMatchObject({
        kind: "waiting",
        text: "Refused words",
        status: { kind: "refused" },
      });
    }),
  );

  it.effect("keeps its words open when the device cannot store them", () =>
    Effect.gen(function* () {
      const { service, mark, disk } = yield* open;
      yield* service.editTextField("comment", mark, "Lost at a quit");
      disk.full = true;

      (yield* expected(service.closeEditor("comment", mark))).toEqual({
        kind: "not-kept",
        text: "Lost at a quit",
        reason: { kind: "not-stored" },
      });
      (yield* expected(service.textDraftFor("comment", mark))).toMatchObject({
        text: "Lost at a quit",
      });
    }),
  );

  it.effect(
    "of a new mark keeps its words when Zotero took the permission away while the user typed",
    () =>
      Effect.gen(function* () {
        const { service, mark, pdf, refuse, seconds } = yield* open;
        const key = randomAnnotationKey(pdf);
        const draft = { ...DRAFT, comment: "Typed words" };
        yield* service.typeNewAnnotation(pdf, key, draft);
        refuse();
        yield* service.editTextField("comment", mark, "Refused words");
        yield* service.annotationState(mark).pipe(
          Effect.tap(() => seconds(1)),
          Effect.repeat({
            until: ({ unsent }) => unsent?.kind === "refused",
            times: 10,
          }),
        );
        yield* service.createAnnotation(pdf, draft, { key });

        (yield* expected(service.closeEditor("comment", key))).toMatchObject({
          kind: "waiting",
          text: "Typed words",
        });
      }),
  );

  it.effect("of a new mark tells when the device cannot store its words", () =>
    Effect.gen(function* () {
      const { service, pdf, disk } = yield* open;
      const key = randomAnnotationKey(pdf);
      const draft = { ...DRAFT, comment: "Typed words" };
      yield* service.typeNewAnnotation(pdf, key, draft);
      disk.full = true;
      yield* service.createAnnotation(pdf, draft, { key });

      (yield* expected(service.closeEditor("comment", key))).toEqual({
        kind: "not-kept",
        text: "Typed words",
        reason: { kind: "not-stored" },
      });
    }),
  );

  it.effect("is one step of Undo when its words were already on the way", () =>
    Effect.gen(function* () {
      const { service, mark, pdf } = yield* open;
      yield* service.openHistory(pdf);
      yield* service.editTextField("comment", mark, "One step");
      yield* Effect.all(
        [
          service.submitTextField("comment", mark),
          service.closeEditor("comment", mark),
        ],
        { concurrency: "unbounded" },
      );

      yield* service.undo(pdf);
      (yield* expected(service.canUndo(pdf))).toBe(false);
    }),
  );
});
