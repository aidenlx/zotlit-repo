import type { QuestionCounts } from "#core/unsent-annotation/question-counts.ts";
import type { WriteReadError } from "#obsidian/annotation-repository/core/model.ts";
import type { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";
import { describe, it } from "@effect/vitest";
import type { Scope } from "effect";
import { Deferred, Effect, Queue } from "effect";
import { TestClock } from "effect/testing";
import { assert, expect } from "vitest";

import { ROUGIER_ANNOTATIONS } from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__/zotero-local-api.ts";

import {
  collect,
  DRAFT,
  GROUP_ATTACHMENT,
  GROUP_ID,
  REMEMBERED_KEY,
  scopedStack,
  setup,
  switchServiceToLocalApi,
  writable,
  zoteroLibrary,
} from "#__fixtures__/annotation-repository.ts";
import {
  expected,
  onlineRepository,
  USER_ID,
} from "#__fixtures__/online-annotations.ts";
import { nextStep } from "#core/unsent-annotation/model.ts";

const PDF = "RGRPDF24";
const HIGHLIGHT = "PUPR5FG5";
const UNDERLINE = "K3JRFLFQ";
const TEXT = "HRK7BG32";
const NOTE = "C94NJNYG";

type Service = AnnotationRepository["Service"];

const desktop = Effect.gen(function* () {
  const stack = yield* scopedStack;
  const { service } = yield* Effect.promise(() =>
    writable(stack, zoteroLibrary().answers),
  );
  yield* service.openHistory(PDF);
  return service;
});

const online = Effect.gen(function* () {
  const { service } = yield* onlineRepository();
  yield* service.hold([PDF]);
  yield* service.read(PDF);
  yield* service.openHistory(PDF);
  return service;
});

const shownAt = Effect.fnUntraced(function* (service: Service, key: string) {
  const held = yield* service.peek(PDF);
  const record = held?.value.annotations.find((entry) => entry.key === key);
  if (!record) return null;
  const { color, comment, text, tags, pageLabel, sortIndex, position } = record;
  return { color, comment, text, tags, pageLabel, sortIndex, position };
});

const keysOf = (service: Service) =>
  Effect.map(service.peek(PDF), (held) =>
    held!.value.annotations.map(({ key }) => key),
  );

const MOVED = {
  position: { pageIndex: 0, rects: [[10.000_4, 20, 30, 40]] },
  sortIndex: "00000|000001|00010",
  text: "Identify",
} as const;
const MOVED_AS_STORED = {
  position: { kind: "pdf-rects", pageIndex: 0, rects: [[10, 20, 30, 40]] },
  sortIndex: MOVED.sortIndex,
  text: "Identify",
};

describe.each([
  ["desktop", desktop],
  ["online library", online],
] as const)("the annotation repository of the %s", (_name, open) => {
  it.effect("creates an annotation, and undoes and redoes the create", () =>
    Effect.gen(function* () {
      const service = yield* open;
      const before = yield* keysOf(service);

      const made = yield* service.createAnnotation(PDF, {
        ...DRAFT,
        comment: "mine",
        tags: [{ name: "method", type: 0 }],
      });

      expect(made.kind).toBe("created");
      const key = made.kind === "created" ? made.annotationKey : "";
      const created = {
        color: "#ffd400",
        comment: "mine",
        text: "Identify Your Message",
        tags: ["method"],
        pageLabel: "1",
        sortIndex: "00000|002041|00170",
        position: {
          kind: "pdf-rects",
          pageIndex: 0,
          rects: [[265.833, 611.202, 374.503, 620.019]],
        },
      };
      (yield* expected(shownAt(service, key))).toEqual(created);

      (yield* expected(service.undo(PDF))).toMatchObject({ kind: "removed" });
      (yield* expected(keysOf(service))).toEqual(before);

      const redone = yield* service.redo(PDF);
      expect(redone).toMatchObject({ kind: "stepped" });
      const again = "annotationKey" in redone ? redone.annotationKey : "";
      (yield* expected(shownAt(service, again))).toEqual(created);
    }),
  );

  it.effect("changes a color, and undoes and redoes the change", () =>
    Effect.gen(function* () {
      const service = yield* open;
      const color = Effect.map(
        shownAt(service, HIGHLIGHT),
        (shown) => shown!.color,
      );

      (yield* expected(service.patchColor(HIGHLIGHT, "#FF6666"))).toEqual({
        kind: "idle",
      });
      (yield* expected(color)).toBe("#ff6666");
      yield* service.undo(PDF);
      (yield* expected(color)).toBe("#2ea8e5");
      yield* service.redo(PDF);
      (yield* expected(color)).toBe("#ff6666");
    }),
  );

  it.effect("changes the color of a group as one step", () =>
    Effect.gen(function* () {
      const service = yield* open;
      const group = [HIGHLIGHT, UNDERLINE];
      const colors = Effect.forEach(
        group,
        (key) => Effect.map(shownAt(service, key), (shown) => shown!.color),
        { concurrency: 1 },
      );

      yield* service.patchColors(group, "#5fb236");
      (yield* expected(colors)).toEqual(["#5fb236", "#5fb236"]);
      yield* service.undo(PDF);
      (yield* expected(colors)).toEqual(["#2ea8e5", "#ff6666"]);
      (yield* expected(service.canUndo(PDF))).toBe(false);
    }),
  );

  it.effect("moves an annotation with its quote", () =>
    Effect.gen(function* () {
      const service = yield* open;
      const before = yield* shownAt(service, HIGHLIGHT);

      yield* service.patchGeometry(HIGHLIGHT, MOVED, "pointer");
      (yield* expected(shownAt(service, HIGHLIGHT))).toEqual({
        ...before,
        ...MOVED_AS_STORED,
      });
      yield* service.undo(PDF);
      (yield* expected(shownAt(service, HIGHLIGHT))).toEqual(before);
    }),
  );

  it.effect("joins the moves of a held key in one step", () =>
    Effect.gen(function* () {
      const service = yield* open;
      const before = yield* shownAt(service, HIGHLIGHT);
      const further = { ...MOVED, sortIndex: "00000|000002|00010" };

      yield* service.patchGeometry(HIGHLIGHT, MOVED, "keyboard");
      yield* service.patchGeometry(HIGHLIGHT, further, "keyboard");
      yield* service.undo(PDF);

      (yield* expected(shownAt(service, HIGHLIGHT))).toEqual(before);
    }),
  );

  it.effect.each(["comment", "text"] as const)(
    "saves the %s of an editor as one step, with nothing to undo while it is open",
    (field) =>
      Effect.gen(function* () {
        const service = yield* open;
        const before = yield* shownAt(service, HIGHLIGHT);

        yield* service.editTextField(field, HIGHLIGHT);
        yield* service.editTextField(field, HIGHLIGHT, "fir");
        const draft = yield* service.editTextField(field, HIGHLIGHT, "first");
        expect(draft).toMatchObject({
          baseline: before![field] ?? "",
          text: "first",
          state: { kind: "editing" },
        });
        (yield* expected(service.canUndo(PDF))).toBe(false);

        (yield* expected(service.submitTextField(field, HIGHLIGHT))).toEqual({
          kind: "idle",
        });
        (yield* expected(service.textDraftFor(field, HIGHLIGHT))).toBeNull();
        (yield* expected(shownAt(service, HIGHLIGHT))).toEqual({
          ...before,
          [field]: "first",
        });
        yield* service.undo(PDF);
        (yield* expected(shownAt(service, HIGHLIGHT))).toEqual(before);
      }),
  );

  it.effect("empties a comment", () =>
    Effect.gen(function* () {
      const service = yield* open;

      yield* service.patchComment(NOTE, "");

      (yield* expected(shownAt(service, NOTE))).toMatchObject({
        comment: null,
      });
    }),
  );

  it.effect("saves the tags of an editor as one step", () =>
    Effect.gen(function* () {
      const service = yield* open;
      const tags = Effect.map(
        shownAt(service, HIGHLIGHT),
        (shown) => shown!.tags,
      );
      yield* service.editTags(HIGHLIGHT);
      yield* service.editTags(HIGHLIGHT, ["a", "b"]);
      yield* service.submitTags(HIGHLIGHT);
      (yield* expected(tags)).toEqual(["a", "b"]);

      yield* service.editTags(HIGHLIGHT);
      yield* service.editTags(HIGHLIGHT, ["b", "c"]);
      yield* service.submitTags(HIGHLIGHT);
      (yield* expected(tags)).toEqual(["b", "c"]);

      yield* service.undo(PDF);
      (yield* expected(Effect.map(tags, (names) => names.toSorted()))).toEqual([
        "a",
        "b",
      ]);
    }),
  );

  it.effect("deletes an annotation, and undoes the delete with all of it", () =>
    Effect.gen(function* () {
      const service = yield* open;
      yield* service.patchComment(TEXT, "kept");
      const before = yield* shownAt(service, TEXT);

      (yield* expected(service.deleteAnnotation(TEXT))).toEqual({
        kind: "idle",
      });
      (yield* expected(keysOf(service))).not.toContain(TEXT);
      const undone = yield* service.undo(PDF);

      const key = "annotationKey" in undone ? undone.annotationKey : "";
      (yield* expected(shownAt(service, key))).toEqual(before);
    }),
  );

  it.effect("deletes a group as one step", () =>
    Effect.gen(function* () {
      const service = yield* open;
      const before = yield* keysOf(service);

      yield* service.deleteAnnotations([HIGHLIGHT, TEXT]);
      (yield* expected(keysOf(service))).toHaveLength(before.length - 2);
      yield* service.undo(PDF);

      (yield* expected(keysOf(service))).toHaveLength(before.length);
      (yield* expected(service.canUndo(PDF))).toBe(false);
    }),
  );

  it.effect("refuses what Zotero cannot store or does not have", () =>
    Effect.gen(function* () {
      const service = yield* open;
      const long = {
        pageIndex: 0,
        width: 1,
        paths: [Array.from({ length: 20_000 }, () => 100.123)],
      };

      (yield* expected(service.patchColor("ABCDEFGH", "#ff6666"))).toEqual({
        kind: "failed",
        failure: { kind: "unknown-annotation" },
      });
      (yield* expected(
        service.createAnnotation(PDF, {
          ...DRAFT,
          type: "ink",
          position: long,
        }),
      )).toEqual({ kind: "failed", failure: { kind: "position-too-large" } });
      (yield* expected(service.canUndo(PDF))).toBe(false);
    }),
  );
});

interface BesideZotero {
  readonly service: Service;
  readonly changeInZotero: (
    key: string,
    to: { readonly comment: string; readonly color?: string },
  ) => void;
  readonly commentInZotero: (key: string) => string | null | undefined;
  readonly readAgain: Effect.Effect<unknown>;
  readonly settled: Effect.Effect<void>;
}

const besideDesktop = Effect.gen(function* (): Effect.fn.Return<
  BesideZotero,
  never,
  Scope.Scope
> {
  const stack = yield* scopedStack;
  const zotero = zoteroLibrary();
  const { service, arrived } = yield* Effect.promise(() =>
    writable(stack, zotero.answers),
  );
  return {
    service,
    changeInZotero: (key, to) => zotero.changeInZotero(key, to),
    commentInZotero: (key) => zotero.at(key)?.comment,
    readAgain: service.refresh(PDF),
    settled: arrived,
  };
});

const besideOnline = Effect.gen(function* (): Effect.fn.Return<
  BesideZotero,
  WriteReadError,
  Scope.Scope
> {
  const { service, zotero, disk, sync } = yield* onlineRepository({
    sends: true,
  });
  yield* service.hold([PDF]);
  yield* service.read(PDF);
  const { library } = zotero;
  const dataOf = (key: string) => library.items.get(key)!.data;
  return {
    service,
    changeInZotero: (key, { comment, color }) => {
      library.updateItem(key, {
        annotationComment: comment,
        ...(color && { annotationColor: color }),
      });
    },
    commentInZotero: (key) => String(dataOf(key)["annotationComment"]),
    readAgain: Effect.suspend(() =>
      sync(
        library.version,
        [...library.items]
          .filter(([, { data }]) => data["itemType"] === "annotation")
          .map(
            ([key, { version, data }]) =>
              `update itemAnnotations set comment = '${String(data["annotationComment"])}'
                 where itemID = (select itemID from items where key = '${key}');
               update items set version = ${version} where key = '${key}';`,
          )
          .join("\n"),
      ),
    ),
    settled: Effect.gen(function* () {
      yield* service.saveTyped;
      const isUnsettled = () =>
        disk.records().some((record) => nextStep(record) !== null);
      for (let second = 0; isUnsettled(); second++) {
        assert(second < 200, "The changes did not settle");
        yield* TestClock.adjust("1 second");
      }
    }),
  };
});

describe.each([
  ["desktop", besideDesktop],
  ["online library", besideOnline],
] as const)("the open questions of the %s", (_name, open) => {
  const following = Effect.fnUntraced(function* (service: Service) {
    const told = yield* Queue.unbounded<QuestionCounts>();
    yield* collect(service.questionCounts(PDF), (counts) =>
      Queue.offer(told, counts),
    );
    return Effect.fnUntraced(function* (awaited: number) {
      const { byAnnotation } = yield* Queue.take(told).pipe(
        Effect.repeat({ until: ({ total }) => total === awaited }),
      );
      return Object.fromEntries(byAnnotation);
    });
  });

  it.effect("go down for each mark and for the PDF with each answer", () =>
    Effect.gen(function* () {
      const { service, changeInZotero, settled } = yield* open;
      const countsAt = yield* following(service);
      (yield* expected(countsAt(0))).toEqual({});

      yield* service.patchComment(HIGHLIGHT, "mine");
      yield* service.patchColor(HIGHLIGHT, "#ff6666");
      yield* service.patchComment(NOTE, "mine");
      changeInZotero(HIGHLIGHT, { comment: "theirs", color: "#5fb236" });
      changeInZotero(NOTE, { comment: "theirs" });
      yield* settled;
      (yield* expected(countsAt(3))).toEqual({ [HIGHLIGHT]: 2, [NOTE]: 1 });

      yield* service.retryWrite(HIGHLIGHT);
      (yield* expected(countsAt(2))).toEqual({ [HIGHLIGHT]: 1, [NOTE]: 1 });
      yield* service.retryWrite(NOTE);
      (yield* expected(countsAt(1))).toEqual({ [HIGHLIGHT]: 1 });
      yield* service.retryWrite(HIGHLIGHT);
      (yield* expected(countsAt(0))).toEqual({});
    }),
  );
});

const changedWhileOpen = Effect.fnUntraced(function* (
  { service, changeInZotero, readAgain }: BesideZotero,
  comment: string,
) {
  const follows = yield* Deferred.make<void>();
  yield* collect(service.annotationChanged, () =>
    Effect.flatMap(service.textDraftFor("comment", HIGHLIGHT), (draft) =>
      draft?.text === comment
        ? Deferred.succeed(follows, undefined)
        : Effect.void,
    ),
  );
  changeInZotero(HIGHLIGHT, { comment });
  yield* readAgain;
  yield* Deferred.await(follows);
});

describe.each([
  ["desktop", besideDesktop],
  ["online library", besideOnline],
] as const)("an open comment field of the %s", (_name, open) => {
  it.effect(
    "takes a change in Zotero once its words are saved, and the user types on",
    () =>
      Effect.gen(function* () {
        const beside = yield* open;
        const { service, commentInZotero, settled } = beside;
        yield* service.editTextField("comment", HIGHLIGHT, "mine");
        yield* settled;
        yield* changedWhileOpen(beside, "theirs");

        yield* service.editTextField("comment", HIGHLIGHT, "theirs and mine");
        yield* settled;

        (yield* expected(service.annotationState(HIGHLIGHT))).toMatchObject({
          mutation: { kind: "idle" },
          unsent: null,
        });
        expect(commentInZotero(HIGHLIGHT)).toBe("theirs and mine");
      }),
  );

  it.effect("keeps its unsent words when Zotero has a change, and asks", () =>
    Effect.gen(function* () {
      const { service, changeInZotero, readAgain, settled } = yield* open;
      const asks = yield* Deferred.make<void>();
      yield* collect(service.writeConflicts, () =>
        Deferred.succeed(asks, undefined),
      );
      yield* service.editTextField("comment", HIGHLIGHT, "mine");
      changeInZotero(HIGHLIGHT, { comment: "theirs" });
      yield* settled;
      yield* Deferred.await(asks);
      yield* readAgain;

      (yield* expected(
        service.textDraftFor("comment", HIGHLIGHT),
      )).toMatchObject({
        text: "mine",
        state: { kind: "conflict", fresh: "theirs" },
      });
    }),
  );
});

it.effect(
  "an untouched open field takes a change of Zotero, and gives Undo no step for it",
  () =>
    Effect.gen(function* () {
      const beside = yield* besideDesktop;
      const { service } = beside;
      yield* service.openHistory(PDF);
      yield* service.editTextField("comment", HIGHLIGHT);
      yield* changedWhileOpen(beside, "theirs");
      yield* service.closeEditor("comment", HIGHLIGHT);

      (yield* expected(service.canUndo(PDF))).toBe(false);
    }),
);

interface WhileReading {
  readonly service: Service;
  readonly startRead: Effect.Effect<void>;
  readonly resume: Effect.Effect<void>;
}

const readingOnDesktop = Effect.gen(function* (): Effect.fn.Return<
  WhileReading,
  never,
  Scope.Scope
> {
  const stack = yield* scopedStack;
  const { service, acquireRead, dbEvents } = yield* Effect.promise(() =>
    writable(stack, zoteroLibrary().answers),
  );
  const entered = yield* Deferred.make<void>();
  const gate = Promise.withResolvers<void>();
  const acquire = acquireRead.getMockImplementation()!;
  return {
    service,
    startRead: Effect.suspend(() => {
      acquireRead.mockImplementation(async () => {
        Deferred.doneUnsafe(entered, Effect.void);
        await gate.promise;
        return acquire();
      });
      dbEvents.emit("changed");
      return Deferred.await(entered);
    }),
    resume: Effect.sync(gate.resolve),
  };
});

const readingOnline = Effect.gen(function* (): Effect.fn.Return<
  WhileReading,
  WriteReadError,
  Scope.Scope
> {
  const { service, reading, sync } = yield* onlineRepository();
  yield* service.hold([PDF]);
  yield* service.read(PDF);
  const entered = yield* Deferred.make<void>();
  const gate = yield* Deferred.make<void>();
  return {
    service,
    startRead: Effect.gen(function* () {
      reading.rowsRead = Effect.andThen(
        Deferred.succeed(entered, undefined),
        Deferred.await(gate),
      );
      yield* Effect.forkChild(sync(6), { startImmediately: true });
      yield* Deferred.await(entered);
    }),
    resume: Deferred.succeed(gate, undefined),
  };
});

describe.each([
  ["desktop", readingOnDesktop],
  ["online library", readingOnline],
] as const)("a read of the %s", (_name, open) => {
  it.effect(
    "lets the user start to edit a comment and tags before it ends",
    () =>
      Effect.gen(function* () {
        const { service, startRead, resume } = yield* open;
        yield* startRead;
        (yield* expected(
          service.editTextField("comment", HIGHLIGHT),
        )).not.toBeNull();
        (yield* expected(service.editTags(HIGHLIGHT))).not.toBeNull();
        yield* resume;
        yield* service.read(PDF);
      }),
  );
});

const GROUP = {
  createdBy: { [HIGHLIGHT]: 7, [TEXT]: USER_ID },
  userID: USER_ID,
};
const inGroupLibrary = () =>
  zoteroLibrary(
    ROUGIER_ANNOTATIONS.map((annotation) => ({
      ...annotation,
      groupID: GROUP_ID,
    })),
  );
const groupOnDesktop = Effect.gen(function* () {
  const stack = yield* scopedStack;
  const { service } = yield* Effect.promise(() =>
    setup(stack, inGroupLibrary().answers, {
      key: REMEMBERED_KEY,
      group: GROUP,
    }),
  );
  yield* service.hold([GROUP_ATTACHMENT]);
  yield* switchServiceToLocalApi(service, GROUP_ATTACHMENT);
  yield* service.read(GROUP_ATTACHMENT);
  return service;
});
const inGroup = (key: string) => `${key}g${GROUP_ID}`;

describe.each([
  ["desktop", groupOnDesktop],
  [
    "online library",
    Effect.gen(function* () {
      const { service } = yield* onlineRepository({ group: GROUP });
      yield* service.hold([GROUP_ATTACHMENT]);
      yield* service.read(GROUP_ATTACHMENT);
      return service;
    }),
  ],
] as const)("a group library of the %s", (_name, open) => {
  it.effect("refuses a change of the annotation of another member", () =>
    Effect.gen(function* () {
      const service = yield* open;
      const key = inGroup(HIGHLIGHT);
      const locked = {
        kind: "failed",
        failure: { kind: "locked", reason: "another-user" },
      };

      (yield* expected(service.patchColor(key, "#ff6666"))).toEqual(locked);
      (yield* expected(service.patchComment(key, "mine"))).toEqual(locked);
      (yield* expected(service.patchGeometry(key, MOVED, "pointer"))).toEqual(
        locked,
      );
      (yield* expected(service.editTextField("comment", key))).toBeNull();
      (yield* expected(service.editTags(key))).toBeNull();
    }),
  );

  it.effect(
    "deletes no annotation of a selection with one of another member",
    () =>
      Effect.gen(function* () {
        const service = yield* open;
        const theirs = inGroup(HIGHLIGHT);
        const mine = inGroup(TEXT);

        (yield* expected(service.deleteAnnotations([mine, theirs]))).toEqual([
          { kind: "idle" },
          {
            kind: "failed",
            failure: { kind: "locked", reason: "another-user" },
          },
        ]);

        const list = yield* service.read(GROUP_ATTACHMENT);
        const keys = list?.annotations.map(({ key }) => key);
        expect(keys).toEqual(expect.arrayContaining([mine, theirs]));
      }),
  );
});
