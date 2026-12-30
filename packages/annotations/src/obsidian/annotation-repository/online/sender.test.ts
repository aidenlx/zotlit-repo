import { it } from "@effect/vitest";
import { Clock, Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";
import { assert, describe, expect } from "vitest";

import {
  DRAFT,
  GROUP_ATTACHMENT,
  GROUP_ID,
} from "#__fixtures__/annotation-repository.ts";
import { deviceDisk } from "#__fixtures__/device-disk.ts";
import {
  API_KEY,
  expected,
  onlineRepository,
  USER_ID,
  WRITE_ALL,
} from "#__fixtures__/online-annotations.ts";
import { losesOnlyCopy } from "#obsidian/annot-view/card-verbs.ts";

const PDF = "RGRPDF24";
const HIGHLIGHT = "PUPR5FG5";
const NOTE = "C94NJNYG";
const COMMENT = "some text comment";

const open = Effect.fnUntraced(function* (
  options: Parameters<typeof onlineRepository>[0] = {},
) {
  const online = yield* onlineRepository({ sends: true, ...options });
  const attachmentKey = options.group ? GROUP_ATTACHMENT : PDF;
  yield* online.service.hold([attachmentKey]);
  yield* online.service.read(attachmentKey);
  yield* online.service.openHistory(attachmentKey);
  return online;
});
type Online = Effect.Success<ReturnType<typeof open>>;

const untilTrue = Effect.fnUntraced(function* (done: Effect.Effect<boolean>) {
  for (let second = 0; !(yield* done); second++) {
    assert(second < 5000, "This state did not come");
    yield* TestClock.adjust("1 second");
  }
});
const until = (done: () => boolean) => untilTrue(Effect.sync(done));
const allSent = ({ waiting }: Online) =>
  untilTrue(Effect.map(waiting, (records) => records.length === 0));
const itemOf = ({ zotero }: Online, key: string) =>
  zotero.library.items.get(key)?.data;
const unsentOf = ({ service }: Online, key: string) =>
  Effect.map(service.annotationState(key), ({ unsent }) => unsent);
const create = Effect.fnUntraced(function* (
  { service }: Online,
  draft: { text?: string; comment?: string; pageLabel?: string } = {},
) {
  const made = yield* service.createAnnotation(PDF, { ...DRAFT, ...draft });
  return made.kind === "created" ? made.annotationKey : "";
});

const IN_GROUP = {
  group: { createdBy: {}, userID: USER_ID },
  knownAccess: {
    userID: USER_ID,
    library: null,
    groups: { [GROUP_ID]: "edit" },
  },
} as const;
const letMembersEdit = (library: Online["zotero"]["library"]) => {
  const { group } = library;
  library.group = {
    ...group!,
    data: { ...group!.data, libraryEditing: "members" },
  };
};
/** ZotLit still knows the edit access that the key had. */
const READ_ONLY_KEY = {
  key: { user: { library: true, write: false } },
  knownAccess: {
    userID: USER_ID,
    library: { access: "edit", notes: true },
    groups: {},
  },
} as const;
const noticesOf = Effect.fnUntraced(function* ({ service }: Online) {
  const told: string[] = [];
  yield* Stream.runForEach(service.writeConflicts, ({ annotationKey }) =>
    Effect.sync(() => told.push(annotationKey)),
  ).pipe(Effect.forkScoped({ startImmediately: true }));
  return told;
});
const POST = { match: ({ method }: { method: string }) => method === "POST" };

describe("the unsent annotations go to Zotero", () => {
  it.effect("as soon as the network comes back", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { service, zotero, sender, disk } = online;
      zotero.library.updateItem(HIGHLIGHT, {
        tags: [{ tag: "auto", type: 1 }],
      });
      yield* online.sync(
        6,
        `update items set version = 6 where itemID = 48;
         insert into tags (tagID, name) values (900, 'auto');
         insert into itemTags (itemID, tagID, type) values (48, 900, 1);`,
      );
      zotero.network.connected = false;
      const key = yield* create(online);
      yield* service.patchColor(HIGHLIGHT, "#ff6666");
      yield* service.editTags(HIGHLIGHT, ["auto", "method"]);
      yield* service.submitTags(HIGHLIGHT);
      yield* service.deleteAnnotation(NOTE);
      yield* until(() =>
        disk.records().some(({ delivery }) => delivery.kind === "unanswered"),
      );
      yield* sender.condition.pipe(
        Stream.filter(({ kind }) => kind === "offline"),
        Stream.runHead,
      );
      expect(zotero.writes()).toEqual([]);

      zotero.network.connected = true;
      const back = yield* Clock.currentTimeMillis;
      yield* online.wake;
      yield* allSent(online);

      expect((yield* Clock.currentTimeMillis) - back).toBeLessThan(10_000);
      expect(itemOf(online, key)).toMatchObject({
        parentItem: PDF,
        annotationType: "highlight",
        annotationText: DRAFT.text,
        annotationComment: "",
        annotationColor: "#ffd400",
        annotationPageLabel: DRAFT.pageLabel,
      });
      expect(itemOf(online, HIGHLIGHT)).toMatchObject({
        annotationColor: "#ff6666",
        annotationText: "Identify Your Message",
        tags: [{ tag: "auto", type: 1 }, { tag: "method" }],
      });
      expect(itemOf(online, NOTE)).toBeUndefined();
      (yield* expected(unsentOf(online, key))).toBeNull();
    }),
  );

  it.effect("with only the changed field for a mark at version 0", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { zotero, service } = online;
      zotero.library.items.get(HIGHLIGHT)!.version = 0;
      yield* online.sync(6, "update items set version = 0 where itemID = 48;");

      yield* service.patchColor(HIGHLIGHT, "#ff6666");
      yield* allSent(online);

      (yield* expected(unsentOf(online, HIGHLIGHT))).toBeNull();
      expect(itemOf(online, HIGHLIGHT)).toMatchObject({
        annotationColor: "#ff6666",
        annotationText: "Identify Your Message",
      });
    }),
  );

  it.effect("when ZotLit can read the key of the account again", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { zotero, service } = online;
      zotero.current.apiKey = null;
      yield* service.patchComment(NOTE, "mine");
      yield* online.wake;
      yield* TestClock.adjust("5 seconds");
      expect(zotero.writes()).toEqual([]);

      zotero.renewKey();
      yield* allSent(online);

      expect(itemOf(online, NOTE)).toMatchObject({ annotationComment: "mine" });
    }),
  );

  it.effect(
    "when the connection that the user marked without works again",
    () =>
      Effect.gen(function* () {
        const online = yield* open();
        const { zotero, disk } = online;
        yield* online.loseConnection;
        const key = yield* create(online);
        yield* TestClock.adjust("5 seconds");
        expect(disk.records()).toMatchObject([{ key }]);
        expect(zotero.writes()).toEqual([]);

        yield* online.onlineLibrary.checkAccess;
        yield* allSent(online);

        expect(itemOf(online, key)).toMatchObject({
          annotationText: DRAFT.text,
        });
      }),
  );

  it.effect("after a restart, only once ZotLit knows the access", () =>
    Effect.gen(function* () {
      const disk = deviceDisk();
      const first = yield* open({ disk });
      const { zotero } = first;
      zotero.network.connected = false;
      yield* first.service.patchComment(NOTE, "mine");
      yield* first.close;
      zotero.network.connected = true;

      const online = yield* open({ disk, zotero, knownAccess: null });
      yield* TestClock.adjust("1 minute");
      expect(disk.records()).toMatchObject([{ key: NOTE }]);
      expect(zotero.writes()).toEqual([]);

      yield* online.onlineLibrary.checkAccess;
      yield* until(() => itemOf(online, NOTE)?.annotationComment === "mine");
    }),
  );

  it.effect("one second after the last change", () =>
    Effect.gen(function* () {
      const { service, zotero } = yield* open();
      yield* service.patchComment(NOTE, "one");
      yield* TestClock.adjust("900 millis");
      yield* service.patchComment(NOTE, "two");
      const last = yield* Clock.currentTimeMillis;
      yield* until(() => zotero.writes().length === 1);

      expect(zotero.times[0]! - last).toBeGreaterThanOrEqual(1000);
    }),
  );

  it.effect.each(["the typed text", "a color"])(
    "with the last words, when a write of %s to the disk ends after them",
    (first) =>
      Effect.gen(function* () {
        const online = yield* open();
        const { service, disk, zotero } = online;
        const started = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        disk.writing = () => {
          started.resolve();
          return gate.promise;
        };
        yield* service.editTextField("comment", NOTE, "first");
        const ending = yield* Effect.forkChild(
          first === "a color"
            ? service.patchColor(NOTE, "#ff6666")
            : TestClock.adjust("500 millis"),
          { startImmediately: true },
        );
        yield* Effect.promise(() => started.promise);
        yield* service.editTextField("comment", NOTE, "first and second");
        gate.resolve();
        yield* Fiber.join(ending);

        yield* until(() => zotero.writes().length > 0);
        yield* allSent(online);
        expect(zotero.writes()).toEqual(["POST"]);
        expect(itemOf(online, NOTE)).toMatchObject({
          annotationComment: "first and second",
        });
        expect(disk.records()).toMatchObject([
          { server: { fields: { comment: "first and second" } } },
        ]);
      }),
  );

  describe.each([
    ["cut and put back", "", COMMENT],
    ["typed and deleted", `${COMMENT} oops`, COMMENT],
  ])(
    "not when the user %s the words during the write",
    (_name, first, back) => {
      const putBackDuringTheWrite = Effect.gen(function* () {
        const online = yield* open();
        const { service, unsent, disk } = online;
        yield* service.editTextField("comment", NOTE, first);
        yield* unsent.storeTyped;
        const started = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        disk.writing = () => {
          started.resolve();
          return gate.promise;
        };
        const due = yield* Effect.forkChild(TestClock.adjust("1 second"), {
          startImmediately: true,
        });
        yield* Effect.promise(() => started.promise);
        yield* service.editTextField("comment", NOTE, back);
        gate.resolve();
        yield* Fiber.join(due);
        yield* unsent.change(
          { target: USER_ID, key: NOTE, replicaVersion: 0 },
          () => null,
        );
        return online;
      });

      it.effect("and Zotero keeps its words", () =>
        Effect.gen(function* () {
          const online = yield* putBackDuringTheWrite;
          yield* TestClock.adjust("1 minute");
          yield* allSent(online);
          expect(online.zotero.writes()).toEqual([]);
          expect(itemOf(online, NOTE)).toMatchObject({
            annotationComment: COMMENT,
          });
        }),
      );

      it.effect("also when the app stops then", () =>
        Effect.gen(function* () {
          const { disk, zotero, close } = yield* putBackDuringTheWrite;
          const left = disk.records();
          yield* close;
          const online = yield* open({ disk: deviceDisk(left), zotero });
          yield* TestClock.adjust("1 minute");
          yield* allSent(online);
          expect(left).toEqual([]);
          expect(zotero.writes()).toEqual([]);
          expect(itemOf(online, NOTE)).toMatchObject({
            annotationComment: COMMENT,
          });
        }),
      );
    },
  );

  it.effect("one time, when the answer of Zotero is lost", () =>
    Effect.gen(function* () {
      const online = yield* open();
      online.zotero.api.inject({ ...POST, loseAnswer: true });
      const key = yield* create(online, {
        text: "a\u0002 quote\r\nof two lines",
        comment: "b\u007f",
        pageLabel: "é".repeat(30),
      });
      yield* allSent(online);

      expect(online.zotero.writes()).toEqual(["POST"]);
      expect(itemOf(online, key)).toMatchObject({
        annotationText: "a quote\nof two lines",
        annotationComment: "b",
      });
      (yield* expected(unsentOf(online, key))).toBeNull();
    }),
  );

  it.effect("one time, when the app stops before the answer", () =>
    Effect.gen(function* () {
      const disk = deviceDisk();
      const first = yield* open({ disk });
      const { zotero } = first;
      const release = zotero.api.hold(POST.match);
      const key = yield* create(first);
      yield* until(() => zotero.writes().length === 1);
      yield* first.close;
      release();
      yield* Effect.promise(() =>
        zotero.api.until(({ inFlight }) => inFlight === 0),
      );
      expect(disk.records()).toMatchObject([
        { key, delivery: { kind: "unanswered" } },
      ]);

      const second = yield* open({ disk, zotero });
      yield* allSent(second);

      expect(zotero.writes()).toEqual(["POST"]);
      (yield* expected(unsentOf(second, key))).toBeNull();
    }),
  );

  it.effect("again after the undo of a delete that arrived", () =>
    Effect.gen(function* () {
      const online = yield* open();
      yield* online.service.deleteAnnotation(HIGHLIGHT);
      yield* allSent(online);
      expect(itemOf(online, HIGHLIGHT)).toBeUndefined();

      yield* online.service.undo(PDF);
      yield* allSent(online);

      expect(itemOf(online, HIGHLIGHT)).toMatchObject({
        annotationText: "Identify Your Message",
        annotationColor: "#2ea8e5",
      });
    }),
  );
});

describe("a change on a computer", () => {
  it.effect(
    "of another field stays, also when a sync ends during the request",
    () =>
      Effect.gen(function* () {
        const online = yield* open();
        const { zotero, service } = online;
        zotero.library.updateItem(NOTE, {
          annotationColor: "#5fb236",
          tags: [{ tag: "a" }],
        });
        const release = zotero.api.hold(POST.match);
        yield* service.patchComment(NOTE, "mine");
        yield* until(() => zotero.writes().length === 1);
        yield* online.sync(
          6,
          `update itemAnnotations set color = '#5fb236' where itemID = 52;
         update items set version = 6 where itemID = 52;`,
        );
        release();
        yield* allSent(online);

        expect(itemOf(online, NOTE)).toMatchObject({
          annotationComment: "mine",
          annotationColor: "#5fb236",
          tags: [{ tag: "a" }],
        });
        (yield* expected(unsentOf(online, NOTE))).toBeNull();
      }),
  );

  it.effect("of the same text asks, and the answer goes to Zotero", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { zotero, service } = online;
      zotero.library.updateItem(NOTE, { annotationComment: "computer" });
      yield* service.patchComment(NOTE, "mine");
      yield* allSent(online);
      (yield* expected(service.annotationState(NOTE))).toMatchObject({
        mutation: {
          kind: "conflict",
          conflict: { write: "comment", attempted: "mine", fresh: "computer" },
        },
      });

      yield* service.retryTextDraft("comment", NOTE);
      yield* allSent(online);
      expect(itemOf(online, NOTE)).toMatchObject({ annotationComment: "mine" });
    }),
  );

  it.effect("of the same text asks, and both texts go to Zotero", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { zotero, service } = online;
      zotero.library.updateItem(NOTE, { annotationComment: "computer" });
      yield* service.patchComment(NOTE, "mine");
      yield* allSent(online);

      const both = { annotationComment: "mine\n\ncomputer" };
      yield* service.keepBothComments(NOTE);
      yield* allSent(online);
      expect(itemOf(online, NOTE)).toMatchObject(both);

      yield* service.undo(PDF);
      yield* allSent(online);
      expect(itemOf(online, NOTE)).toMatchObject({ annotationComment: "mine" });

      yield* service.redo(PDF);
      yield* allSent(online);
      expect(itemOf(online, NOTE)).toMatchObject(both);
    }),
  );

  it.effect("stays when the user undoes the editor that was open", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { zotero, service } = online;
      yield* service.editTextField("comment", NOTE, "mine");
      yield* until(() => itemOf(online, NOTE)?.annotationComment === "mine");
      yield* allSent(online);
      const version = zotero.library.updateItem(NOTE, {
        annotationComment: "computer",
      });
      yield* online.sync(
        version,
        `update itemAnnotations set comment = 'computer' where itemID = 52;
         update items set version = ${version} where itemID = 52;`,
      );
      yield* service.submitTextField("comment", NOTE);

      (yield* expected(service.undo(PDF))).toEqual({
        kind: "changed",
        annotationKey: NOTE,
      });
      yield* allSent(online);
      expect(itemOf(online, NOTE)).toMatchObject({
        annotationComment: "computer",
      });
    }),
  );

  it.effect("goes when the user picks the first color at the question", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { zotero, service } = online;
      zotero.library.updateItem(NOTE, { annotationColor: "#5fb236" });
      yield* service.patchColor(NOTE, "#ff6666");
      yield* allSent(online);

      const question = {
        kind: "conflict",
        conflict: { write: "color", attempted: "#ffd400", fresh: "#5fb236" },
      };
      (yield* expected(service.patchColor(NOTE, "#ffd400"))).toEqual(question);
      (yield* expected(service.mutationFor(NOTE))).toEqual(question);
      yield* allSent(online);
      expect(itemOf(online, NOTE)).toMatchObject({
        annotationColor: "#5fb236",
      });

      yield* service.retryWrite(NOTE);
      yield* allSent(online);
      expect(itemOf(online, NOTE)).toMatchObject({
        annotationColor: "#ffd400",
      });
    }),
  );

  it.effect.each([
    ["for good", "deleteItem", true],
    ["to the trash", "trashItem", false],
  ] as const)(
    "%s: a Delete here asks only when it ends the last copy",
    ([, remove, asks]) =>
      Effect.gen(function* () {
        const online = yield* open();
        online.zotero.library[remove](NOTE);
        yield* online.service.patchComment(NOTE, "mine");
        yield* allSent(online);
        const unsent = yield* unsentOf(online, NOTE);
        expect(unsent).toMatchObject({ kind: "deleted-in-zotero" });
        expect(losesOnlyCopy(unsent)).toBe(asks);
      }),
  );

  it.effect("asks again when the user undoes a Delete at the question", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { zotero, service } = online;
      zotero.library.deleteItem(NOTE);
      yield* service.patchComment(NOTE, "mine");
      yield* allSent(online);
      const asked = yield* unsentOf(online, NOTE);
      expect(asked).toMatchObject({ kind: "deleted-in-zotero" });

      zotero.network.connected = false;
      yield* service.deleteAnnotation(NOTE);
      yield* TestClock.adjust("5 seconds");
      yield* service.undo(PDF);
      (yield* expected(unsentOf(online, NOTE))).toEqual(asked);

      zotero.network.connected = true;
      yield* TestClock.adjust("5 minutes");
      expect(itemOf(online, NOTE)).toBeUndefined();
      (yield* expected(unsentOf(online, NOTE))).toEqual(asked);
    }),
  );

  it.effect("that put it in the trash asks, and the user can keep it", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { zotero, service } = online;
      zotero.library.trashItem(NOTE);
      yield* service.patchComment(NOTE, "mine");
      yield* allSent(online);
      (yield* expected(unsentOf(online, NOTE))).toEqual({
        kind: "deleted-in-zotero",
        onlyCopy: false,
        mayHaveArrived: false,
      });

      yield* service.retryWrite(NOTE);
      yield* allSent(online);
      expect(itemOf(online, NOTE)).toMatchObject({ annotationComment: "mine" });
      expect(itemOf(online, NOTE)).not.toHaveProperty("deleted");
    }),
  );

  it.effect(
    "of another field asks nothing when a position has many digits",
    () =>
      Effect.gen(function* () {
        const online = yield* open();
        const { zotero, service } = online;
        const annotationPosition = JSON.stringify({
          pageIndex: 0,
          rects: [[100.123456789, 200.987654321, 300.5555555, 210.0000001]],
        });
        zotero.library.updateItem(HIGHLIGHT, { annotationPosition });
        yield* online.sync(
          6,
          `update itemAnnotations set position = '${annotationPosition}' where itemID = 48;
         update items set version = 6 where itemID = 48;`,
        );
        zotero.library.updateItem(HIGHLIGHT, { annotationComment: "computer" });
        yield* service.editTextField("text", HIGHLIGHT, "mine");
        yield* service.submitTextField("text", HIGHLIGHT);
        yield* allSent(online);

        expect(itemOf(online, HIGHLIGHT)).toMatchObject({
          annotationText: "mine",
          annotationComment: "computer",
        });
      }),
  );

  it.effect("of the same tag asks nothing", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { zotero, service } = online;
      zotero.library.updateItem(NOTE, { tags: [{ tag: "a", type: 1 }] });
      yield* service.editTags(NOTE, ["a", "b"]);
      yield* service.submitTags(NOTE);
      yield* allSent(online);

      expect(itemOf(online, NOTE)).toMatchObject({
        tags: [{ tag: "a" }, { tag: "b" }],
      });
    }),
  );
});

describe("when Zotero refuses", () => {
  it.effect("a key that ZotLit took for one with edit access", () =>
    Effect.gen(function* () {
      const online = yield* open(READ_ONLY_KEY);
      const { zotero, service, onlineLibrary } = online;
      (yield* expected(service.capabilityFor(PDF))).toEqual({
        kind: "writable",
      });

      yield* service.patchComment(NOTE, "mine");
      yield* until(() => online.access.asked === 1);
      yield* allSent(online);
      expect(zotero.writes()).toEqual(["POST"]);
      (yield* expected(unsentOf(online, NOTE))).toEqual({
        kind: "refused",
        refusal: { kind: "no-write-access" },
        wish: "save",
        onlyCopy: false,
        mayHaveArrived: false,
      });

      zotero.give(WRITE_ALL);
      yield* onlineLibrary.checkAccess;
      yield* until(() => itemOf(online, NOTE)?.annotationComment === "mine");
      expect(online.disk.records()).not.toEqual([]);
    }),
  );

  it.effect(
    "a connection for reading only: the annotation waits on this device, and goes when the user gave the permission",
    () =>
      Effect.gen(function* () {
        const reading = { user: { library: true, write: false } };
        const readOnly = {
          key: reading,
          knownAccess: {
            userID: USER_ID,
            library: { access: "no-permission", notes: true },
            groups: {},
          },
        } as const;
        const disk = deviceDisk();
        const first = yield* open({ ...readOnly, disk });
        const { zotero } = first;
        const key = yield* create(first);
        yield* first.service.patchComment(key, "mine");
        yield* allSent(first);
        (yield* expected(unsentOf(first, key))).toMatchObject({
          kind: "refused",
          refusal: { kind: "no-write-access" },
        });
        expect(zotero.writes()).toEqual([]);
        yield* first.close;

        zotero.give(WRITE_ALL);
        const second = yield* open({ ...readOnly, disk, zotero });
        yield* second.onlineLibrary.checkAccess;
        yield* until(() => zotero.writes().length === 1);
        yield* allSent(second);

        expect(itemOf(second, key)).toMatchObject({
          annotationComment: "mine",
        });
      }),
  );

  it.effect("a role with no edit access, the user can read the reason", () =>
    Effect.gen(function* () {
      const online = yield* open(IN_GROUP);
      const key = `${NOTE}g${GROUP_ID}`;
      yield* online.service.patchComment(key, "mine");
      yield* allSent(online);

      (yield* expected(unsentOf(online, key))).toMatchObject({
        kind: "refused",
        refusal: { kind: "library-read-only" },
      });
      expect(online.access.asked).toBe(1);
    }),
  );

  it.effect(
    "a group that the account left, and Try again sends the change when the group is back",
    () =>
      Effect.gen(function* () {
        const online = yield* open(IN_GROUP);
        const { zotero, service, onlineLibrary } = online;
        const key = `${NOTE}g${GROUP_ID}`;
        const refused = {
          kind: "refused",
          refusal: { kind: "group-lost" },
        };
        zotero.network.connected = false;
        yield* service.patchComment(key, "mine");
        yield* until(() => zotero.times.length > 0);
        zotero.api.leaveGroup(GROUP_ID);
        zotero.network.connected = true;
        yield* onlineLibrary.checkAccess;
        yield* allSent(online);
        (yield* expected(unsentOf(online, key))).toMatchObject(refused);
        yield* service.retryWrite(key);
        yield* allSent(online);
        (yield* expected(unsentOf(online, key))).toMatchObject(refused);
        expect(zotero.writes()).toEqual([]);

        const { library } = zotero;
        letMembersEdit(library);
        zotero.api.groups.set(GROUP_ID, library);
        yield* service.retryWrite(key);
        yield* until(() => itemOf(online, NOTE)?.annotationComment === "mine");
      }),
  );

  it.effect(
    "a role with no edit access, and Try again on one change asks one time for all of the group",
    () =>
      Effect.gen(function* () {
        const online = yield* open(IN_GROUP);
        const { service, zotero, access } = online;
        const told = yield* noticesOf(online);
        const keys = [`${NOTE}g${GROUP_ID}`, `${HIGHLIGHT}g${GROUP_ID}`];
        for (const key of keys) yield* service.patchComment(key, "mine");
        yield* allSent(online);
        yield* until(() => told.length === 2);

        yield* service.retryWrite(keys[0]!);
        (yield* expected(online.waiting)).toHaveLength(2);
        yield* allSent(online);
        yield* TestClock.adjust("1 minute");
        for (const key of keys)
          (yield* expected(unsentOf(online, key))).toMatchObject({
            kind: "refused",
            refusal: { kind: "library-read-only" },
          });
        expect(access.asked).toBe(2);
        expect(told).toHaveLength(2);
        expect(zotero.writes()).toEqual(["POST"]);

        letMembersEdit(zotero.library);
        yield* service.retryWrite(keys[0]!);
        yield* until(() =>
          [NOTE, HIGHLIGHT].every(
            (key) => itemOf(online, key)?.annotationComment === "mine",
          ),
        );
        expect(access.asked).toBe(3);
      }),
  );

  it.effect(
    "a group that the account left, the changes of the own library still go",
    () =>
      Effect.gen(function* () {
        const disk = deviceDisk();
        const first = yield* open({ ...IN_GROUP, disk });
        first.zotero.network.connected = false;
        yield* first.service.createAnnotation(GROUP_ATTACHMENT, DRAFT);
        yield* until(() => first.zotero.times.length > 0);
        yield* first.service.undo(GROUP_ATTACHMENT);
        yield* first.close;

        const second = yield* open({
          disk,
          knownAccess: {
            userID: USER_ID,
            library: { access: "edit", notes: true },
            groups: {},
          },
        });
        yield* second.service.patchComment(NOTE, "mine");
        yield* TestClock.adjust("10 seconds");

        expect(itemOf(second, NOTE)).toMatchObject({
          annotationComment: "mine",
        });
        const asked = second.zotero.times.length;
        yield* TestClock.adjust("10 minutes");
        expect(second.zotero.times).toHaveLength(asked);
      }),
  );

  it.effect(
    "a group that the account left, and the undo of a delete with a lost answer goes when the group is back",
    () =>
      Effect.gen(function* () {
        const online = yield* open(IN_GROUP);
        const { zotero, service, onlineLibrary } = online;
        const { library } = zotero;
        letMembersEdit(library);
        zotero.api.inject({
          match: ({ method }) => method === "DELETE",
          loseAnswer: true,
        });
        yield* service.deleteAnnotation(`${NOTE}g${GROUP_ID}`);
        yield* until(() => itemOf(online, NOTE) === undefined);
        yield* service.undo(GROUP_ATTACHMENT);
        zotero.api.leaveGroup(GROUP_ID);
        yield* onlineLibrary.checkAccess;
        yield* TestClock.adjust("10 seconds");
        zotero.api.groups.set(GROUP_ID, library);
        yield* onlineLibrary.checkAccess;
        yield* until(() => itemOf(online, NOTE) !== undefined);

        expect(itemOf(online, NOTE)).toMatchObject({
          annotationComment: "some text comment",
        });
      }),
  );

  it.effect(
    "a group that turned read-only, with no paper open: each change gives one notice, and a deleted mark is back until the group takes changes again",
    () =>
      Effect.gen(function* () {
        const comment = `${NOTE}g${GROUP_ID}`;
        const deleted = `${HIGHLIGHT}g${GROUP_ID}`;
        const disk = deviceDisk();
        const first = yield* open({ ...IN_GROUP, disk });
        const { zotero } = first;
        zotero.network.connected = false;
        yield* first.service.patchComment(comment, "mine");
        yield* first.service.deleteAnnotation(deleted);
        yield* first.close;
        zotero.network.connected = true;

        const online = yield* onlineRepository({ ...IN_GROUP, disk, zotero });
        const { service, onlineLibrary } = online;
        const told: string[] = [];
        yield* Stream.runForEach(
          service.writeConflicts,
          ({ annotationKey, unsent }) =>
            Effect.sync(() => told.push(`${annotationKey} ${unsent?.kind}`)),
        ).pipe(Effect.forkScoped({ startImmediately: true }));
        yield* until(() => told.length === 2);
        expect(online.access.asked).toBe(1);
        yield* onlineLibrary.checkAccess;
        yield* TestClock.adjust("1 minute");
        expect(told.toSorted()).toEqual(
          [`${comment} refused`, `${deleted} refused`].toSorted(),
        );

        yield* service.hold([GROUP_ATTACHMENT]);
        yield* service.read(GROUP_ATTACHMENT);
        const isShown = Effect.map(service.peek(GROUP_ATTACHMENT), (held) =>
          held!.value.annotations.some(({ key }) => key === deleted),
        );
        (yield* expected(isShown)).toBe(true);

        letMembersEdit(zotero.library);
        const redrawn = yield* service.annotationsChanged.pipe(
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );
        yield* onlineLibrary.checkAccess;
        yield* Fiber.join(redrawn);
        (yield* expected(isShown)).toBe(false);
      }),
  );

  it.effect(
    "a change, and the undo of a delete that did not leave yet keeps the annotation",
    () =>
      Effect.gen(function* () {
        const online = yield* open(READ_ONLY_KEY);
        const { zotero, service, onlineLibrary } = online;
        yield* service.patchComment(HIGHLIGHT, "mine");
        yield* TestClock.adjust("800 millis");
        yield* service.deleteAnnotation(NOTE);
        yield* untilTrue(
          Effect.map(
            unsentOf(online, NOTE),
            (unsent) => unsent?.kind === "refused",
          ),
        );
        expect(zotero.writes()).toEqual(["POST"]);

        (yield* expected(service.undo(PDF))).toEqual({
          kind: "stepped",
          annotationKey: NOTE,
        });
        zotero.give(WRITE_ALL);
        yield* onlineLibrary.checkAccess;
        yield* until(
          () => itemOf(online, HIGHLIGHT)?.annotationComment === "mine",
        );
        yield* allSent(online);
        expect(zotero.writes()).toEqual(["POST", "POST"]);
        expect(itemOf(online, NOTE)).toBeDefined();
      }),
  );

  it.effect.each(["Keep", "Undo"])(
    "a delete, and the mark stays on the screen during %s",
    (way) =>
      Effect.gen(function* () {
        const online = yield* open(READ_ONLY_KEY);
        const { service, disk } = online;
        yield* service.deleteAnnotation(NOTE);
        yield* allSent(online);
        const mark = Effect.map(service.peek(PDF), (held) =>
          held!.value.annotations.find(({ key }) => key === NOTE),
        );
        const shown = (yield* mark)!;
        const started = Promise.withResolvers<void>();
        const written = Promise.withResolvers<void>();
        disk.writing = () => {
          started.resolve();
          return written.promise;
        };
        const gesture = yield* Effect.forkChild(
          way === "Keep"
            ? Effect.asVoid(service.discardConflict(NOTE, shown))
            : Effect.asVoid(service.undo(PDF)),
          { startImmediately: true },
        );
        yield* Effect.promise(() => started.promise);
        const during = yield* mark;
        written.resolve();
        yield* Fiber.join(gesture);

        expect(during).toEqual(shown);
        (yield* expected(mark)).toEqual(shown);
        yield* allSent(online);
        expect(online.zotero.writes()).toEqual(["DELETE"]);
      }),
  );

  it.effect(
    "a delete that the user gave up, and its undo deletes the mark when Zotero allows it",
    () =>
      Effect.gen(function* () {
        const online = yield* open(READ_ONLY_KEY);
        const { zotero, service, onlineLibrary } = online;
        yield* service.deleteAnnotation(NOTE);
        yield* allSent(online);
        const held = yield* service.peek(PDF);
        const mark = held!.value.annotations.find(({ key }) => key === NOTE)!;
        yield* service.discardConflict(NOTE, mark);
        yield* TestClock.adjust("1 second");
        (yield* expected(unsentOf(online, NOTE))).toBeNull();

        yield* service.undo(PDF);
        zotero.give(WRITE_ALL);
        yield* onlineLibrary.checkAccess;
        yield* allSent(online);
        expect(itemOf(online, NOTE)).toBeUndefined();
      }),
  );

  it.effect("a delete in a library that lost its edit access is not sent", () =>
    Effect.gen(function* () {
      const online = yield* open(IN_GROUP);
      const key = `${NOTE}g${GROUP_ID}`;
      yield* online.service.deleteAnnotation(key);
      yield* online.onlineLibrary.checkAccess;
      yield* allSent(online);

      expect(online.zotero.writes()).toEqual([]);
      (yield* expected(unsentOf(online, key))).toMatchObject({
        kind: "refused",
      });
    }),
  );

  it.effect(
    "a library that lost its edit access, the card of a waiting change is drawn again",
    () =>
      Effect.gen(function* () {
        const { service, onlineLibrary } = yield* open(IN_GROUP);
        const key = `${NOTE}g${GROUP_ID}`;
        yield* service.patchComment(key, "mine");
        const seen: string[] = [];
        yield* Stream.runForEach(service.annotationChanged, (changed) =>
          Effect.sync(() => seen.push(changed)),
        ).pipe(Effect.forkScoped({ startImmediately: true }));
        yield* onlineLibrary.checkAccess;
        yield* TestClock.adjust("100 millis");
        expect(seen).toEqual([key]);
      }),
  );

  it.effect("an old key of the account, the change goes with the new key", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { zotero, access, service } = online;
      zotero.api.revokeKey(API_KEY);
      access.onCheck = () => zotero.renewKey();
      yield* service.patchComment(NOTE, "mine");
      yield* allSent(online);

      expect(itemOf(online, NOTE)).toMatchObject({ annotationComment: "mine" });
    }),
  );

  it.effect("a PDF that Zotero does not have, other annotations go on", () =>
    Effect.gen(function* () {
      const online = yield* open();
      const { zotero, service } = online;
      const pdf = zotero.library.items.get(PDF)!;
      zotero.library.items.delete(PDF);
      const key = yield* create(online);
      yield* allSent(online);
      (yield* expected(unsentOf(online, key))).toEqual({
        kind: "refused",
        refusal: { kind: "pdf-not-in-zotero" },
        wish: "save",
        onlyCopy: true,
        mayHaveArrived: false,
      });

      zotero.library.items.set(PDF, pdf);
      yield* service.patchComment(NOTE, "mine");
      yield* allSent(online);
      expect(itemOf(online, NOTE)).toMatchObject({ annotationComment: "mine" });
    }),
  );

  it.effect(
    "a PDF that Zotero does not have, and Try again on one annotation sends all when the PDF is back",
    () =>
      Effect.gen(function* () {
        const online = yield* open();
        const { zotero, service } = online;
        const pdf = zotero.library.items.get(PDF)!;
        zotero.library.items.delete(PDF);
        const keys = [yield* create(online), yield* create(online)];
        yield* allSent(online);

        zotero.library.items.set(PDF, pdf);
        yield* service.retryWrite(keys[0]!);
        yield* allSent(online);
        expect(keys.map((key) => itemOf(online, key)?.parentItem)).toEqual([
          PDF,
          PDF,
        ]);
      }),
  );
});

it.effect("waits as long as Zotero asks", () =>
  Effect.gen(function* () {
    const online = yield* open();
    const { zotero, service } = online;
    zotero.api.inject({
      ...POST,
      answer: { status: 429, headers: { "Retry-After": "120" } },
    });
    yield* service.patchComment(NOTE, "mine");
    yield* until(() => zotero.writes().length === 1);
    yield* service.sendCondition.pipe(
      Stream.filter((condition) => condition?.kind === "paused"),
      Stream.runHead,
    );
    yield* online.wake;
    yield* allSent(online);
    expect(itemOf(online, NOTE)).toMatchObject({ annotationComment: "mine" });
    const [first, second] = zotero.times;
    expect(second! - first!).toBeGreaterThanOrEqual(120_000);
  }),
);

it.effect("does not send the records of another account", () =>
  Effect.gen(function* () {
    const disk = deviceDisk();
    const first = yield* open({ disk });
    first.zotero.network.connected = false;
    yield* first.service.patchComment(NOTE, "mine");
    yield* first.close;
    const [record] = disk.records();
    const other = { ...record!, target: 7 };
    const online = yield* open({ disk: deviceDisk([other]) });

    yield* online.service.patchColor(HIGHLIGHT, "#ff6666");
    yield* until(
      () => itemOf(online, HIGHLIGHT)?.annotationColor === "#ff6666",
    );

    expect(online.zotero.writes()).toEqual(["POST"]);
    expect(itemOf(online, NOTE)).toMatchObject({
      annotationComment: "some text comment",
    });
    expect(online.disk.records()).toContainEqual(other);
  }),
);
