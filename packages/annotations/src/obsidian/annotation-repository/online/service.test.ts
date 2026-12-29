import type { Exchange } from "#core/unsent-annotation/answers.ts";
import type {
  ServerCopy,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  DRAFT,
  GROUP_ATTACHMENT,
  GROUP_ID,
  nextChangeOf,
} from "#__fixtures__/annotation-repository.ts";
import { deviceDisk } from "#__fixtures__/device-disk.ts";
import {
  expected,
  onlineRepository,
  USER_ID,
} from "#__fixtures__/online-annotations.ts";
import {
  answeredBy,
  departed,
  isSendable,
} from "#core/unsent-annotation/answers.ts";
import { markOf, markUnit } from "#core/unsent-annotation/mark.ts";
import { shownFields } from "#core/unsent-annotation/model.ts";

const PDF = "RGRPDF24";
const HIGHLIGHT = "PUPR5FG5";
const NOTE = "C94NJNYG";

const open = Effect.fnUntraced(function* (
  options: Parameters<typeof onlineRepository>[0] = {},
) {
  const online = yield* onlineRepository(options);
  const attachmentKey = options?.group ? GROUP_ATTACHMENT : PDF;
  yield* online.service.hold([attachmentKey]);
  yield* online.service.read(attachmentKey);
  yield* online.service.openHistory(attachmentKey);
  const shown = (key: string) =>
    Effect.map(
      online.service.peek(attachmentKey),
      (held) =>
        held!.value.annotations.find((record) => record.key === key) ?? null,
    );
  return { ...online, shown };
});

type Online = Effect.Success<ReturnType<typeof open>>;

const answerWith = (
  { unsent }: Online,
  key: string,
  answer: (record: UnsentAnnotation) => UnsentAnnotation,
) =>
  unsent.change({ target: USER_ID, key, replicaVersion: 0 }, (record) =>
    record ? answer(record) : null,
  );
const sent = (record: UnsentAnnotation, exchange: Exchange) => {
  if (!isSendable(record)) throw new Error("Nothing to send");
  return answeredBy(departed(record), exchange);
};
const fieldsOf = (record: UnsentAnnotation) =>
  shownFields(record, { row: null, turnedDown: false })!;
const found = (record: UnsentAnnotation, item: ServerCopy) =>
  sent(record, { step: "read", answer: { kind: "item", item } });
const missing = (record: UnsentAnnotation, libraryVersion: number) =>
  sent(record, { step: "read", answer: { kind: "no-item", libraryVersion } });
const tooLarge = (record: UnsentAnnotation) =>
  sent(record, {
    step: "save",
    answer: { kind: "refused", refusal: { kind: "too-large" } },
  });
const savedAs = (version: number) => (record: UnsentAnnotation) =>
  sent(record, {
    step: "save",
    answer: {
      kind: "item",
      item: { version, fields: fieldsOf(record), trashed: false },
    },
  });

const syncedFields = ({ server }: UnsentAnnotation) => {
  if (typeof server === "string") throw new Error("Nothing is synced");
  return server.fields;
};
const changedOnComputer = (record: UnsentAnnotation) =>
  found(record, {
    version: 6,
    fields: { ...syncedFields(record), color: "#5fb236" },
    trashed: false,
  });

const discard = Effect.fnUntraced(function* (
  { service, shown }: Online,
  key: string,
) {
  yield* service.discardConflict(key, (yield* shown(key))!);
  yield* TestClock.adjust("1 second");
});

const setComment = (text: string) =>
  `update itemAnnotations set comment = '${text}' where itemID = 52;
   update items set version = 6 where itemID = 52;`;

describe("a change waits on this device", () => {
  it.effect("until the replica shows the version that Zotero saved", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { service, disk, shown } = online;
      yield* service.patchComment(NOTE, "mine");
      const state = yield* service.annotationState(NOTE);
      expect(state.unsent?.kind).toBe("waiting");

      yield* answerWith(online, NOTE, savedAs(6));
      (yield* expected(service.annotationState(NOTE))).toMatchObject({
        unsent: null,
      });
      yield* online.sync(5);
      (yield* expected(shown(NOTE))).toMatchObject({ comment: "mine" });
      expect(disk.records()).toHaveLength(1);

      yield* online.sync(6, setComment("mine"));
      (yield* expected(shown(NOTE))).toMatchObject({ comment: "mine" });
      expect(disk.records()).toEqual([]);
    }),
  );

  it.effect("and shows again after a restart", () =>
    Effect.gen(function* () {
      const disk = deviceDisk();
      const first = yield* open({ disk });
      yield* first.service.patchComment(NOTE, "mine");
      yield* first.service.deleteAnnotation(HIGHLIGHT);
      const made = yield* first.service.createAnnotation(PDF, DRAFT);
      yield* first.close;

      const { shown } = yield* open({ disk });

      (yield* expected(shown(NOTE))).toMatchObject({ comment: "mine" });
      (yield* expected(shown(HIGHLIGHT))).toBeNull();
      const key = made.kind === "created" ? made.annotationKey : "";
      (yield* expected(shown(key))).toMatchObject({ text: DRAFT.text });
    }),
  );

  it.effect("and tells since when, until Zotero has it", () =>
    Effect.gen(function* () {
      const disk = deviceDisk();
      const first = yield* open({ disk });
      yield* TestClock.adjust("1 second");
      yield* first.service.editTextField("comment", NOTE, "typed");
      yield* TestClock.adjust("5 seconds");
      yield* first.service.editTextField("comment", NOTE, "typed on");
      yield* first.service.patchColor(NOTE, "#ff6666");
      yield* first.close;

      const second = yield* open({ disk });
      const { service } = second;
      (yield* expected(service.annotationState(NOTE))).toMatchObject({
        unsent: { since: 1000 },
      });
      yield* answerWith(second, NOTE, savedAs(6));
      yield* service.patchComment(NOTE, "later");
      (yield* expected(service.annotationState(NOTE))).toMatchObject({
        unsent: { since: 6000 },
      });
    }),
  );

  it.effect("also when the user leaves an editor open", () =>
    Effect.gen(function* () {
      const disk = deviceDisk();
      const { service, close } = yield* open({ disk });
      yield* service.editTextField("comment", NOTE, "typed");
      yield* close;

      const { shown } = yield* open({ disk });

      (yield* expected(shown(NOTE))).toMatchObject({ comment: "typed" });
    }),
  );

  it.effect("and the user is told when the device cannot store it", () =>
    Effect.gen(function* () {
      const { service, disk, shown } = yield* open();
      const notStored = { kind: "failed", failure: { kind: "not-stored" } };
      yield* service.editTextField("comment", NOTE, "typed");
      disk.full = true;

      (yield* expected(service.patchColor(HIGHLIGHT, "#ff6666"))).toEqual(
        notStored,
      );
      (yield* expected(service.createAnnotation(PDF, DRAFT))).toEqual(
        notStored,
      );
      (yield* expected(service.submitTextField("comment", NOTE))).toEqual(
        notStored,
      );

      (yield* expected(shown(HIGHLIGHT))).toMatchObject({ color: "#2ea8e5" });
      (yield* expected(service.textDraftFor("comment", NOTE))).toMatchObject({
        text: "typed",
        state: notStored,
      });
      (yield* expected(service.canUndo(PDF))).toBe(false);
    }),
  );
});

describe("the same field changed on the computer", () => {
  const clash = Effect.gen(function* () {
    const online = yield* open();
    const { service } = online;
    yield* service.editTextField("comment", NOTE, "my");
    yield* online.sync(6, setComment("computer"));
    yield* service.editTextField("comment", NOTE, "mine");
    const outcome = yield* service.submitTextField("comment", NOTE);
    expect(outcome).toEqual({
      kind: "conflict",
      conflict: { write: "comment", attempted: "mine", fresh: "computer" },
    });
    (yield* expected(service.textDraftFor("comment", NOTE))).toMatchObject({
      text: "mine",
      state: { kind: "conflict", fresh: "computer" },
    });
    const state = yield* service.annotationState(NOTE);
    expect(state.unsent?.kind).toBe("question");
    return online;
  });

  it.effect("keeps the text of the user when the user says so", () =>
    Effect.gen(function* () {
      const { service, shown } = yield* clash;
      yield* service.retryTextDraft("comment", NOTE);

      (yield* expected(shown(NOTE))).toMatchObject({ comment: "mine" });
      const state = yield* service.annotationState(NOTE);
      expect(state).toMatchObject({
        mutation: { kind: "idle" },
        unsent: { kind: "waiting" },
        textDrafts: { comment: null },
      });
    }),
  );

  it.effect("takes the text of Zotero when the user undoes the answer", () =>
    Effect.gen(function* () {
      const { service, shown, disk } = yield* clash;
      yield* service.retryTextDraft("comment", NOTE);

      yield* service.undo(PDF);
      (yield* expected(shown(NOTE))).toMatchObject({ comment: "computer" });
      expect(disk.records()).toEqual([]);

      yield* service.redo(PDF);
      yield* service.patchComment(NOTE, "mine and more");
      yield* service.undo(PDF);
      (yield* expected(shown(NOTE))).toMatchObject({ comment: "mine" });
    }),
  );

  it.effect("undoes to no comment when Zotero had none to keep", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { service, shown } = online;
      yield* service.patchComment(NOTE, "mine");
      yield* answerWith(online, NOTE, (record) =>
        found(record, {
          version: 6,
          fields: { ...syncedFields(record), comment: null },
          trashed: false,
        }),
      );
      yield* service.keepBothComments(NOTE);
      (yield* expected(shown(NOTE))).toMatchObject({ comment: "mine" });

      yield* service.undo(PDF);
      (yield* expected(shown(NOTE))).toMatchObject({ comment: null });
    }),
  );

  it.effect("does not stop a change of another field", () =>
    Effect.gen(function* () {
      const { service } = yield* clash;

      (yield* expected(service.patchColor(NOTE, "#ff6666"))).toEqual({
        kind: "idle",
      });
    }),
  );

  it.effect("takes the text of Zotero when the user says so", () =>
    Effect.gen(function* () {
      const { service, shown, disk } = yield* clash;
      const changed = yield* nextChangeOf(service);
      yield* service.discardTextDraft("comment", NOTE);
      yield* changed;

      (yield* expected(shown(NOTE))).toMatchObject({ comment: "computer" });
      expect(disk.records()).toEqual([]);
    }),
  );

  it.effect("sends the text of the user when the user undoes that", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { service, shown, disk } = online;
      yield* service.patchComment(NOTE, "mine");
      yield* online.sync(6, setComment("computer"));
      yield* answerWith(online, NOTE, (record) =>
        found(record, {
          version: 6,
          fields: { ...fieldsOf(record), comment: "computer" },
          trashed: false,
        }),
      );
      yield* discard(online, NOTE);
      (yield* expected(shown(NOTE))).toMatchObject({ comment: "computer" });

      yield* service.undo(PDF);
      (yield* expected(shown(NOTE))).toMatchObject({ comment: "mine" });
      expect(disk.records()).toMatchObject([
        { wish: { changes: { comment: { seen: "computer", to: "mine" } } } },
      ]);
    }),
  );

  it.effect("undoes and redoes its answers one by one", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { service, shown, disk } = online;
      const { position, sortIndex } = DRAFT;
      yield* service.patchComment(HIGHLIGHT, "mine");
      yield* service.patchGeometry(
        HIGHLIGHT,
        { position, sortIndex, text: "mine" },
        "pointer",
      );
      yield* service.patchColor(HIGHLIGHT, "#ff6666");
      yield* answerWith(online, HIGHLIGHT, (record) =>
        found(record, {
          version: 6,
          fields: {
            comment: "computer",
            color: "#5fb236",
            mark: markUnit({
              ...markOf(syncedFields(record)),
              text: "computer",
            }),
          },
          trashed: false,
        }),
      );
      const parts = Effect.map(shown(HIGHLIGHT), (mark) => [
        mark?.comment,
        mark?.color,
        mark?.text,
      ]);
      yield* discard(online, HIGHLIGHT);
      yield* service.retryWrite(HIGHLIGHT);
      yield* service.retryWrite(HIGHLIGHT);
      (yield* expected(parts)).toEqual(["computer", "#ff6666", "mine"]);
      const answered = disk.records();

      yield* service.undo(PDF);
      (yield* expected(parts)).toEqual(["computer", "#5fb236", "mine"]);
      yield* service.undo(PDF);
      (yield* expected(parts)).toEqual(["computer", "#5fb236", "computer"]);
      yield* service.undo(PDF);
      (yield* expected(parts)).toEqual(["mine", "#5fb236", "computer"]);
      expect(disk.records().map(({ wish }) => wish)).toEqual([
        {
          kind: "save",
          changes: { comment: { seen: "computer", to: "mine" } },
        },
      ]);

      for (let step = 0; step < 3; step += 1) yield* service.redo(PDF);
      (yield* expected(parts)).toEqual(["computer", "#ff6666", "mine"]);
      expect(disk.records()).toEqual(
        answered.map((record) => ({ ...record, unsentSince: 1000 })),
      );
    }),
  );

  it.effect("gives back the page label of Zotero with its position", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { service, shown, disk } = online;
      const { position, sortIndex } = DRAFT;
      yield* service.patchGeometry(NOTE, { position, sortIndex }, "pointer");
      yield* answerWith(online, NOTE, (record) => {
        const fields = syncedFields(record);
        const mark = { ...markOf(fields), pageLabel: "xii" };
        return found(record, {
          version: 6,
          fields: { ...fields, mark: markUnit(mark) },
          trashed: false,
        });
      });
      yield* service.retryWrite(NOTE);
      (yield* expected(shown(NOTE))).not.toMatchObject({ pageLabel: "xii" });

      yield* service.undo(PDF);
      (yield* expected(shown(NOTE))).toMatchObject({ pageLabel: "xii" });
      expect(disk.records().map(({ wish }) => wish)).toEqual([
        { kind: "save", changes: {} },
      ]);
    }),
  );

  it.effect("keeps each unsent change when the user keeps the annotation", () =>
    Effect.gen(function* () {
      const { service, shown } = yield* clash;
      yield* service.patchColor(NOTE, "#ff6666");
      yield* service.deleteAnnotation(NOTE);
      const changed = yield* nextChangeOf(service);
      yield* service.discardConflict(NOTE, (yield* shown(NOTE))!);
      yield* changed;

      (yield* expected(shown(NOTE))).toMatchObject({
        comment: "mine",
        color: "#ff6666",
      });
      (yield* expected(service.mutationFor(NOTE))).toMatchObject({
        kind: "conflict",
        conflict: { write: "comment", attempted: "mine", fresh: "computer" },
      });
    }),
  );

  it.effect(
    "takes no edit until the user answers a question about a delete",
    () =>
      Effect.gen(function* () {
        const { service, shown } = yield* clash;
        yield* service.deleteAnnotation(NOTE);
        const refused = {
          kind: "failed",
          failure: { kind: "locked", reason: "delete-question" },
        };

        (yield* expected(service.patchColor(NOTE, "#ff6666"))).toEqual(refused);
        (yield* expected(service.patchComment(NOTE, "new"))).toEqual(refused);
        (yield* expected(
          service.patchColors([HIGHLIGHT, NOTE], "#ff6666"),
        )).toContainEqual(refused);
        (yield* expected(service.editTextField("comment", NOTE))).toBeNull();
        (yield* expected(service.editTags(NOTE, ["new"]))).toBeNull();
        (yield* expected(shown(HIGHLIGHT))).toMatchObject({ color: "#2ea8e5" });

        const changed = yield* nextChangeOf(service);
        yield* service.discardConflict(NOTE, (yield* shown(NOTE))!);
        yield* changed;
        (yield* expected(service.patchColor(NOTE, "#ff6666"))).toEqual({
          kind: "idle",
        });
        (yield* expected(shown(NOTE))).toMatchObject({
          comment: "mine",
          color: "#ff6666",
        });
      }),
  );

  it.effect("asks about a delete with what Zotero has now", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { service, shown } = online;
      const { text, position } = (yield* shown(NOTE))!;
      yield* service.patchComment(NOTE, "mine");
      yield* service.deleteAnnotation(NOTE);
      yield* answerWith(online, NOTE, (record) => {
        const { mark, comment } = syncedFields(record);
        const fields = {
          comment: comment!,
          mark: markUnit({ ...markOf({ mark }), pageLabel: "xii" }),
          color: "#5fb236",
          "tag:computer": "0",
        };
        return found(record, { version: 6, fields, trashed: false });
      });

      (yield* expected(service.mutationFor(NOTE))).toEqual({
        kind: "conflict",
        conflict: {
          write: "delete",
          attempted: null,
          fresh: {
            comment: "some text comment",
            color: "#5fb236",
            text,
            position,
            pageLabel: "xii",
            tags: ["computer"],
          },
        },
      });
    }),
  );

  it.effect("keeps the annotation when the user undoes its delete", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { service, shown } = online;
      yield* service.patchComment(NOTE, "mine");
      yield* service.deleteAnnotation(NOTE);
      yield* answerWith(online, NOTE, changedOnComputer);
      (yield* expected(service.mutationFor(NOTE))).toMatchObject({
        conflict: { write: "delete" },
      });

      (yield* expected(service.undo(PDF))).toEqual({
        kind: "stepped",
        annotationKey: NOTE,
      });
      (yield* expected(shown(NOTE))).toMatchObject({
        comment: "mine",
        color: "#5fb236",
        lock: null,
      });
    }),
  );

  it.effect("deletes again when the user undoes the answer to keep it", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { service, shown, disk } = online;
      yield* service.deleteAnnotation(NOTE);
      yield* answerWith(online, NOTE, changedOnComputer);
      yield* discard(online, NOTE);
      (yield* expected(shown(NOTE))).toMatchObject({ color: "#5fb236" });

      yield* service.undo(PDF);
      (yield* expected(shown(NOTE))).toBeNull();
      expect(disk.records()).toMatchObject([
        { wish: { kind: "delete", theirs: null } },
      ]);
    }),
  );

  it.effect("shows the unsent text again when Zotero refuses the delete", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { service, shown } = online;
      yield* service.patchComment(NOTE, "mine");
      yield* service.deleteAnnotation(NOTE);
      yield* answerWith(online, NOTE, changedOnComputer);
      yield* service.deleteAnnotation(NOTE);
      yield* answerWith(online, NOTE, tooLarge);

      (yield* expected(shown(NOTE))).toMatchObject({
        comment: "mine",
        color: "#5fb236",
      });
    }),
  );

  it.effect("can undo and redo the text while the question is open", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { service, shown } = online;
      yield* service.patchComment(NOTE, "first");
      yield* service.patchColor(NOTE, "#ff6666");
      yield* service.patchComment(NOTE, "second");
      yield* answerWith(online, NOTE, (record) =>
        found(record, {
          version: 6,
          fields: { ...fieldsOf(record), comment: "computer" },
          trashed: false,
        }),
      );

      (yield* expected(service.undo(PDF))).toEqual({
        kind: "stepped",
        annotationKey: NOTE,
      });
      (yield* expected(shown(NOTE))).toMatchObject({ comment: "first" });
      yield* service.redo(PDF);
      (yield* expected(shown(NOTE))).toMatchObject({ comment: "second" });
      for (let step = 0; step < 3; step += 1) yield* service.undo(PDF);
      (yield* expected(service.mutationFor(NOTE))).toMatchObject({
        conflict: { attempted: "some text comment", fresh: "computer" },
      });
    }),
  );

  it.effect(
    "gives the unsent text back when the user undoes a delete that Zotero answered",
    () =>
      Effect.gen(function* () {
        const online = yield* clash;
        const { service, shown } = online;
        yield* answerWith(online, NOTE, (record) =>
          found(record, {
            version: 6,
            fields: { ...syncedFields(record), comment: "computer" },
            trashed: false,
          }),
        );

        (yield* expected(service.deleteAnnotation(NOTE))).toMatchObject({
          kind: "conflict",
          conflict: { write: "delete" },
        });
        (yield* expected(shown(NOTE))).toMatchObject({ comment: "computer" });
        yield* service.deleteAnnotation(NOTE);
        (yield* expected(shown(NOTE))).toBeNull();
        yield* answerWith(online, NOTE, (record) => missing(record, 7));
        yield* service.undo(PDF);

        (yield* expected(shown(NOTE))).toMatchObject({ comment: "mine" });
      }),
  );
});

describe("an annotation that was deleted on the computer", () => {
  const trashed = Effect.gen(function* () {
    const online = yield* open();
    const { service } = online;
    yield* service.patchComment(NOTE, "mine");
    yield* answerWith(online, NOTE, (record) =>
      found(record, {
        version: 6,
        fields: fieldsOf(record),
        trashed: true,
      }),
    );
    (yield* expected(service.annotationState(NOTE))).toMatchObject({
      unsent: { kind: "deleted-in-zotero" },
    });
    return online;
  });

  it.effect("comes back with the change when the user keeps it", () =>
    Effect.gen(function* () {
      const { service, shown } = yield* trashed;
      yield* service.retryWrite(NOTE);

      (yield* expected(shown(NOTE))).toMatchObject({ comment: "mine" });
      (yield* expected(service.annotationState(NOTE))).toMatchObject({
        unsent: { kind: "waiting" },
      });

      yield* service.undo(PDF);
      (yield* expected(shown(NOTE))).toBeNull();
    }),
  );

  it.effect("goes when the user drops the change", () =>
    Effect.gen(function* () {
      const online = yield* trashed;
      const { service, shown } = online;
      yield* discard(online, NOTE);
      (yield* expected(shown(NOTE))).toBeNull();

      yield* service.undo(PDF);
      (yield* expected(shown(NOTE))).toMatchObject({ comment: "mine" });
    }),
  );
});

describe("a change that Zotero refuses", () => {
  it.effect("comes back when the user undoes that it was given up", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { service, shown, disk } = online;
      const made = yield* service.createAnnotation(PDF, DRAFT);
      const key = made.kind === "created" ? made.annotationKey : "";
      yield* service.patchComment(NOTE, "mine");
      yield* service.patchColor(NOTE, "#ff6666");
      yield* answerWith(online, key, tooLarge);
      yield* answerWith(online, NOTE, tooLarge);
      yield* discard(online, key);
      yield* discard(online, NOTE);
      expect(disk.records()).toEqual([]);

      yield* service.undo(PDF);
      (yield* expected(shown(NOTE))).toMatchObject({
        comment: "mine",
        color: "#ff6666",
      });
      yield* service.undo(PDF);
      (yield* expected(shown(key))).toMatchObject({ text: DRAFT.text });

      yield* service.redo(PDF);
      yield* service.redo(PDF);
      (yield* expected(shown(key))).toBeNull();
      (yield* expected(shown(NOTE))).toMatchObject({
        comment: "some text comment",
        color: "#ffd400",
      });
    }),
  );

  it.effect("adds no undo step when the user tries again", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { service, shown } = online;
      yield* service.patchComment(NOTE, "mine");
      yield* answerWith(online, NOTE, tooLarge);
      yield* service.retryWrite(NOTE);

      yield* service.undo(PDF);
      (yield* expected(shown(NOTE))).toMatchObject({
        comment: "some text comment",
      });
      (yield* expected(service.canUndo(PDF))).toBe(false);
    }),
  );
});

it.effect("asks about a deletion that syncs while the user types", () =>
  Effect.gen(function* () {
    const online = yield* open();
    const { service, shown } = online;
    yield* service.editTextField("comment", NOTE, "typed");
    yield* online.sync(6, "delete from itemAnnotations where itemID = 52");

    (yield* expected(shown(NOTE))).toMatchObject({ comment: "typed" });
    yield* answerWith(online, NOTE, (record) => missing(record, 6));
    (yield* expected(service.annotationState(NOTE))).toMatchObject({
      unsent: { kind: "deleted-in-zotero" },
      textDrafts: { comment: { text: "typed", state: { kind: "editing" } } },
    });
  }),
);

it.effect("discards an annotation only as the question showed it", () =>
  Effect.gen(function* () {
    const online = yield* open();
    const { service, shown } = online;
    yield* service.patchComment(NOTE, "first");
    yield* answerWith(online, NOTE, (record) => missing(record, 6));
    const asked = (yield* shown(NOTE))!;
    yield* service.editTextField("comment", NOTE, "first and second");

    yield* service.discardConflict(NOTE, asked);
    yield* TestClock.adjust("1 second");
    (yield* expected(shown(NOTE))).toMatchObject({
      comment: "first and second",
    });

    const now = (yield* shown(NOTE))!;
    yield* online.sync(7, "delete from itemAnnotations where itemID = 52");
    yield* service.discardConflict(NOTE, now);
    yield* TestClock.adjust("1 second");
    (yield* expected(shown(NOTE))).toBeNull();
  }),
);

it.effect("an automatic tag stays automatic when it comes back", () =>
  Effect.gen(function* () {
    const { service, shown, sync } = yield* open();
    yield* sync(
      6,
      `insert into tags (tagID, name) values (900, 'auto');
       insert into itemTags (itemID, tagID, type) values (52, 900, 1);`,
    );
    const automatic = { tagDetails: [{ name: "auto", type: 1 }] };
    (yield* expected(shown(NOTE))).toMatchObject(automatic);
    yield* service.editTags(NOTE);
    yield* service.editTags(NOTE, []);
    yield* service.submitTags(NOTE);
    (yield* expected(shown(NOTE))).toMatchObject({ tags: [] });

    yield* service.undo(PDF);
    (yield* expected(shown(NOTE))).toMatchObject(automatic);

    yield* service.editTags(NOTE);
    const removed = yield* nextChangeOf(service);
    yield* service.editTags(NOTE, []);
    yield* removed;
    const back = yield* nextChangeOf(service);
    yield* service.discardTagDraft(NOTE);
    yield* back;
    (yield* expected(shown(NOTE))).toMatchObject(automatic);
  }),
);

describe("a text that Zotero cannot store", () => {
  it.effect("is cut before it is stored, and the user is told", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const quote = `${"a".repeat(7499)}\u{1f600}end`;

      const made = yield* online.service.createAnnotation(PDF, {
        ...DRAFT,
        text: quote,
        pageLabel: "é".repeat(30),
      });

      const key = made.kind === "created" ? made.annotationKey : "";
      (yield* expected(online.shown(key))).toMatchObject({
        text: `${"a".repeat(7499)}\u{1f600}`,
        pageLabel: "é".repeat(25),
      });
      expect(online.notices.notices).toHaveLength(1);
    }),
  );

  it.effect("loses the characters that Zotero removes", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { service, shown } = online;
      yield* service.editTextField("comment", NOTE, "a\u0002b\tc\nd\u007f");
      yield* service.submitTextField("comment", NOTE);
      yield* service.editTags(NOTE, [" to\u0000do "]);
      yield* service.submitTags(NOTE);

      (yield* expected(shown(NOTE))).toMatchObject({
        comment: "ab\tc\nd",
        tags: ["todo"],
      });
      expect(online.notices.notices).toEqual([]);
    }),
  );
});

describe("a text that is longer than Zotero takes", () => {
  const end = " the end";
  const quote = `${"a".repeat(7500)}${end}`;
  const tag = `${"b".repeat(255)}${end}`;
  const typing = {
    text: {
      type: Effect.fnUntraced(function* ({ service }: Online, text: string) {
        yield* service.editTextField("text", HIGHLIGHT, text);
        yield* service.submitTextField("text", HIGHLIGHT);
      }),
      shown: ({ shown }: Online) =>
        Effect.map(shown(HIGHLIGHT), (mark) => mark?.text),
      long: quote,
      short: "short",
    },
    tag: {
      type: Effect.fnUntraced(function* ({ service }: Online, name: string) {
        yield* service.editTags(HIGHLIGHT, [name]);
        yield* service.submitTags(HIGHLIGHT);
      }),
      shown: ({ shown }: Online) =>
        Effect.map(shown(HIGHLIGHT), (mark) => mark?.tags[0]),
      long: tag,
      short: "short",
    },
  } as const;
  const refused = (field: "text" | "tag") => ({
    unsent: { kind: "refused", refusal: { kind: "too-long", field } },
  });

  it.effect.each(["text", "tag"] as const)(
    "stays whole and is not sent, until the user shortens it: %s",
    (field) =>
      Effect.gen(function* () {
        const online = yield* open({ sends: true });
        const { service, zotero } = online;
        const { type, shown, long, short } = typing[field];
        yield* type(online, long);
        yield* service.patchComment(HIGHLIGHT, "another field");
        yield* TestClock.adjust("10 seconds");

        (yield* expected(shown(online))).toBe(long);
        (yield* expected(service.annotationState(HIGHLIGHT))).toMatchObject(
          refused(field),
        );
        expect(zotero.writes()).toEqual([]);

        yield* type(online, short);
        yield* TestClock.adjust("10 seconds");
        (yield* expected(shown(online))).toBe(short);
        expect(zotero.library.items.get(HIGHLIGHT)?.data).toMatchObject({
          annotationComment: "another field",
          ...(field === "text"
            ? { annotationText: short }
            : { tags: [{ tag: short }] }),
        });
      }),
  );

  it.effect.each(["text", "tag"] as const)(
    "comes back whole when the user undoes a delete: %s",
    (field) =>
      Effect.gen(function* () {
        const online = yield* open({ sends: true });
        const { service, zotero } = online;
        const { type, shown, long } = typing[field];
        yield* type(online, long);
        yield* service.deleteAnnotation(HIGHLIGHT);
        yield* TestClock.adjust("10 seconds");
        expect(zotero.library.items.has(HIGHLIGHT)).toBe(false);

        yield* service.undo(PDF);
        (yield* expected(shown(online))).toBe(long);
      }),
  );
});

describe("a tag name that is not a tag yet", () => {
  const half = Effect.fnUntraced(function* (
    options: Parameters<typeof onlineRepository>[0] = {},
  ) {
    const online = yield* open({ sends: true, ...options });
    yield* online.service.editTags(NOTE);
    yield* online.service.typeTag(NOTE, "method");
    yield* TestClock.adjust("10 seconds");
    return online;
  });
  const tagsIn = ({ zotero }: Online) =>
    zotero.library.items.get(NOTE)?.data.tags;

  it.effect("is a tag after the system ends the app, and not sooner", () =>
    Effect.gen(function* () {
      const first = yield* half();
      const { zotero } = first;
      (yield* expected(first.shown(NOTE))).toMatchObject({ tags: [] });
      expect(zotero.writes()).toEqual([]);
      const disk = deviceDisk(first.disk.records());

      const second = yield* open({ sends: true, disk, zotero });
      (yield* expected(second.shown(NOTE))).toMatchObject({ tags: ["method"] });
      yield* TestClock.adjust("10 seconds");
      expect(tagsIn(second)).toMatchObject([{ tag: "method" }]);
    }),
  );

  it.effect("is a tag when its editor closes, and Undo takes it back", () =>
    Effect.gen(function* () {
      const { service, shown } = yield* half();
      yield* service.closeTagEditor(NOTE);
      (yield* expected(shown(NOTE))).toMatchObject({ tags: ["method"] });
      yield* service.submitTags(NOTE);

      yield* service.undo(PDF);
      (yield* expected(shown(NOTE))).toMatchObject({ tags: [] });
    }),
  );

  it.effect("goes when the user empties the field or discards the tags", () =>
    Effect.gen(function* () {
      const { service, shown, disk } = yield* half();
      yield* service.typeTag(NOTE, "");
      yield* service.submitTags(NOTE);
      (yield* expected(shown(NOTE))).toMatchObject({ tags: [] });

      yield* service.editTags(NOTE);
      yield* service.typeTag(NOTE, "again");
      yield* service.discardTagDraft(NOTE);
      yield* TestClock.adjust("1 second");
      expect(disk.records()).toEqual([]);
    }),
  );
});

describe("an open editor whose annotation a sync removes", () => {
  const removed = Effect.fnUntraced(function* (field: "comment" | "tags") {
    const online = yield* open({ sends: true });
    const { service, zotero } = online;
    yield* field === "tags"
      ? service.editTags(NOTE)
      : service.editTextField(field, NOTE);
    zotero.library.deleteItem(NOTE);
    yield* online.sync(6, "delete from itemAnnotations where itemID = 52");
    (yield* expected(service.annotationState(NOTE))).toMatchObject({
      gone: false,
    });
    return online;
  });

  it.effect("keeps the words that the user types then, and asks", () =>
    Effect.gen(function* () {
      const { service, shown } = yield* removed("comment");
      yield* service.editTextField("comment", NOTE, "typed");
      yield* service.submitTextField("comment", NOTE);
      const nextRequest = TestClock.adjust("5 seconds");
      yield* nextRequest;
      yield* nextRequest;

      (yield* expected(service.annotationState(NOTE))).toMatchObject({
        unsent: { kind: "deleted-in-zotero" },
      });
      (yield* expected(shown(NOTE))).toMatchObject({ comment: "typed" });
    }),
  );

  it.effect.each(["comment", "tags"] as const)(
    "goes with the annotation when the user types nothing: %s",
    (field) =>
      Effect.gen(function* () {
        const { service, shown, disk } = yield* removed(field);
        (yield* expected(shown(NOTE))).not.toBeNull();

        yield* field === "tags"
          ? service.closeTagEditor(NOTE)
          : service.closeEditor(field, NOTE);
        (yield* expected(shown(NOTE))).toBeNull();
        expect(disk.records()).toEqual([]);
      }),
  );
});

describe("a delete that the user may not do", () => {
  it.effect("is refused for the annotation of another member", () =>
    Effect.gen(function* () {
      const { service, disk } = yield* open({
        group: { createdBy: { [HIGHLIGHT]: 7 }, userID: USER_ID },
      });
      const refused = yield* service.deleteAnnotation(
        `${HIGHLIGHT}g${GROUP_ID}`,
      );

      expect(refused).toEqual({
        kind: "failed",
        failure: { kind: "locked", reason: "another-user" },
      });
      expect(disk.records()).toEqual([]);
    }),
  );

  it.effect("is refused in a library that the user may only read", () =>
    Effect.gen(function* () {
      const { service, disk } = yield* open({
        capability: { kind: "read-only", reason: "library-read-only" },
      });

      (yield* expected(service.deleteAnnotation(HIGHLIGHT))).toMatchObject({
        kind: "failed",
        failure: { kind: "library-read-only" },
      });
      expect(disk.records()).toEqual([]);
    }),
  );
});

describe("the edit access", () => {
  it.effect("is that of the library that holds the PDF", () =>
    Effect.gen(function* () {
      const { service } = yield* onlineRepository({
        knownAccess: {
          userID: USER_ID,
          library: { access: "edit", notes: true },
          groups: { [GROUP_ID]: "group-read-only" },
        },
      });

      (yield* expected(service.capabilityFor(PDF))).toEqual({
        kind: "writable",
      });
      (yield* expected(service.capabilityFor(GROUP_ATTACHMENT))).toEqual({
        kind: "read-only",
        reason: "group-read-only",
      });
    }),
  );

  it.effect("ends while the user types, and all of the text is stored", () =>
    Effect.gen(function* () {
      const { service, access, disk } = yield* open();
      yield* service.editTextField("comment", NOTE, "typed");
      access.capability = { kind: "read-only", reason: "group-read-only" };
      yield* service.editTextField("comment", NOTE, "typed after");

      (yield* expected(service.submitTextField("comment", NOTE))).toEqual({
        kind: "idle",
      });
      expect(disk.records()).toMatchObject([
        { wish: { changes: { comment: { to: "typed after" } } } },
      ]);
      (yield* expected(service.patchColor(NOTE, "#ff6666"))).toMatchObject({
        kind: "failed",
      });
    }),
  );
});

it.effect("does not show or remove the records of another account", () =>
  Effect.gen(function* () {
    const disk = deviceDisk();
    const first = yield* open({ disk });
    yield* first.service.patchComment(NOTE, "mine");
    yield* first.service.patchColor(HIGHLIGHT, "#ff6666");
    yield* answerWith(first, HIGHLIGHT, tooLarge);
    (yield* expected(first.service.annotationState(HIGHLIGHT))).toMatchObject({
      unsent: { kind: "refused", onlyCopy: false },
    });
    yield* first.close;
    const [, record] = disk.records();
    const other = { ...record!, target: 7, key: "ABCDEFGH" };
    const online = yield* open({
      disk: deviceDisk([...disk.records(), other]),
    });

    (yield* expected(online.shown("ABCDEFGH"))).toBeNull();

    yield* online.unsent.removeAll(USER_ID);
    expect(online.disk.records()).toEqual([other]);
    (yield* expected(online.shown(NOTE))).toMatchObject({
      comment: "some text comment",
    });
  }),
);

it.effect("reads again when a sync ends during the first read", () =>
  Effect.gen(function* () {
    const { service, reading, sync } = yield* onlineRepository();
    yield* service.hold([PDF, "EPUBBKS2"]);
    yield* service.read("EPUBBKS2");
    const entered = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    reading.rowsRead = Effect.andThen(
      Deferred.succeed(entered, undefined),
      Deferred.await(gate),
    );
    const list = yield* Effect.forkChild(service.read(PDF), {
      startImmediately: true,
    });
    yield* Deferred.await(entered);
    reading.rowsRead = Effect.void;

    yield* sync(6, setComment("computer"));
    yield* Deferred.succeed(gate, undefined);

    const read = yield* Fiber.join(list);
    const note = read?.annotations.find(({ key }) => key === NOTE);
    expect(note?.comment).toBe("computer");
  }),
);

it.effect("stores what the user types within half a second", () =>
  Effect.gen(function* () {
    const { service, unsent, disk } = yield* open();
    const stored = yield* Queue.unbounded<void>();
    yield* Stream.runForEach(unsent.changes, () =>
      Queue.offer(stored, undefined),
    ).pipe(Effect.forkScoped({ startImmediately: true }));

    yield* service.editTextField("comment", NOTE, "ty");
    yield* service.editTextField("comment", NOTE, "typed");
    yield* TestClock.adjust("500 millis");
    yield* Queue.take(stored);

    expect(disk.records()).toMatchObject([
      { wish: { changes: { comment: { to: "typed" } } } },
    ]);
  }),
);

it.effect("stores the last words when an earlier write ends after them", () =>
  Effect.gen(function* () {
    const { service, disk, shown } = yield* open();
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    disk.writing = () => {
      started.resolve();
      return gate.promise;
    };
    yield* service.editTextField("comment", NOTE, "first");
    yield* TestClock.adjust("500 millis");
    yield* Effect.promise(() => started.promise);
    yield* service.editTextField("comment", NOTE, "first and second");
    const ended = Promise.withResolvers<void>();
    disk.writing = async () => ended.resolve();
    gate.resolve();
    yield* Effect.promise(() => gate.promise);
    yield* TestClock.adjust("1 second");
    yield* Effect.promise(() => ended.promise);

    (yield* expected(shown(NOTE))).toMatchObject({
      comment: "first and second",
    });
    expect(disk.records()).toMatchObject([
      { wish: { changes: { comment: { to: "first and second" } } } },
    ]);
  }),
);
