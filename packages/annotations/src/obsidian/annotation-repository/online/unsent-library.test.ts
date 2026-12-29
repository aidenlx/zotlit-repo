// @vitest-environment happy-dom
import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import type {
  OpenOutcome,
  OpenTarget,
} from "#obsidian/attachment-open/open-target.ts";
import { it } from "@effect/vitest";
import { Effect, Layer, PubSub, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import type { App, ConfirmationModal } from "obsidian";
import { expect, vi } from "vitest";

import { answerConfirmation } from "@zotlit/obsidian-kit/__fixtures__/confirm.ts";
import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { EditAccess } from "@zotlit/plugin-services/core/library-source/access.ts";
import { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import type { UnsentLibraryState } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsEvent } from "@zotlit/zotero-reads/client/service.ts";
import type { WebSyncStatus } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import { presentOnlineZotero } from "./edit-access.ts";
import { presentLocalZotero } from "./local-access.ts";
import { UnsentSender } from "./sender.ts";
import { UnsentAnnotations } from "./unsent-annotations.ts";
import type { PresentZotero } from "./unsent-library.ts";
import { layerUnsentLibrary } from "./unsent-library.ts";

import {
  DRAFT,
  GROUP_ATTACHMENT,
  GROUP_ID,
} from "#__fixtures__/annotation-repository.ts";
import { deviceDisk } from "#__fixtures__/device-disk.ts";
import {
  expected,
  onlineRepository,
  USER_ID,
} from "#__fixtures__/online-annotations.ts";
import { accessPrompt } from "#obsidian/annot-view/card-conflict.ts";
import { AnnotationViewReveal } from "#obsidian/annot-view/view-reveal.ts";
import { onlineAccessNotice } from "#obsidian/annotation-repository/capability-notices.ts";
import { layerCapabilityNotices } from "#obsidian/annotation-repository/notices.ts";
import { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";
import { TargetOpener } from "#obsidian/attachment-open/open-target.ts";

const KNOWN: EditAccess = {
  kind: "known",
  access: { userID: USER_ID, library: null, groups: {} },
};

const READ_ONLY = {
  userID: USER_ID,
  library: { access: "no-permission", notes: false },
  groups: {},
} as const;

const libraryOf = (
  online: Effect.Success<ReturnType<typeof onlineRepository>>,
  access: EditAccess,
  {
    opened = [],
    asked = [],
    revealAnnotation = null,
    present = presentOnlineZotero({
      access: Effect.succeed(access),
      askAccess: () => Effect.sync(() => void asked.push("askAccess")),
    }),
  }: {
    readonly present?: PresentZotero;
    readonly asked?: string[];
    readonly opened?: OpenTarget[];
    readonly revealAnnotation?: AnnotationViewReveal["Service"]["revealAnnotation"];
  } = {},
) =>
  UnsentLibrary.pipe(
    Effect.provide(
      layerUnsentLibrary(present, stubService<App>("App", {})).pipe(
        Layer.provide([
          Layer.succeed(UnsentAnnotations, online.unsent),
          Layer.succeed(UnsentSender, online.sender),
          online.reads,
          Layer.succeed(AnnotationViewReveal, {
            cardShown: () => false,
            revealAnnotation,
          }),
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
    const online = yield* onlineRepository({
      knownAccess: READ_ONLY,
      key: { user: { library: true, write: false } },
    });
    yield* online.service.hold(["RGRPDF24"]);
    yield* online.service.read("RGRPDF24");
    yield* online.service.patchComment("C94NJNYG", "mine");
    yield* TestClock.adjust("10 seconds");
    const { changes, left } = yield* libraryOf(online, {
      kind: "known",
      access: READ_ONLY,
    });
    const [state] = yield* Stream.runCollect(Stream.take(changes, 1));
    (yield* expected(Effect.succeed(state))).toMatchObject({
      summary: { waiting: 0, notAllowed: 1 },
    });
    (yield* expected(left)).toMatchObject({ count: 1 });
  }),
);

it.effect(
  "names the paper of an annotation that waits for a decision, and opens it in the PDF or on its card",
  () =>
    Effect.gen(function* () {
      const online = yield* onlineRepository();
      yield* online.service.hold(["RGRPDF24"]);
      yield* online.service.read("RGRPDF24");
      yield* online.service.editTextField("comment", "C94NJNYG", "my");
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
      const { changes, open } = yield* libraryOf(online, KNOWN, { opened });
      const [state] = yield* Stream.runCollect(Stream.take(changes, 1));
      (yield* expected(Effect.succeed(state?.toDecide))).toEqual([
        {
          label: "Ten Simple Rules",
          attachmentKey: "RGRPDF24",
          annotationKeys: ["C94NJNYG"],
        },
      ]);
      const target = { attachmentKey: "RGRPDF24", annotationKey: "C94NJNYG" };
      yield* open(target);
      (yield* expected(Effect.succeed(opened))).toMatchObject([
        { attachmentKey: "RGRPDF24", annotationKey: "C94NJNYG" },
      ]);

      const revealAnnotation = vi.fn();
      const desktop = yield* libraryOf(online, KNOWN, {
        opened,
        revealAnnotation,
      });
      yield* desktop.open(target);
      expect(revealAnnotation).toHaveBeenCalledExactlyOnceWith("C94NJNYG", {
        itemKey: "RUGIER24",
        attachmentKey: "RGRPDF24",
      });
      expect(opened).toHaveLength(1);
    }),
);

it.effect(
  "reads the papers one time while the user types on another annotation",
  () =>
    Effect.gen(function* () {
      const online = yield* onlineRepository();
      const { service } = online;
      yield* service.hold(["RGRPDF24"]);
      yield* service.read("RGRPDF24");
      yield* service.editTextField("comment", "C94NJNYG", "my");
      yield* online.sync(
        6,
        `update itemAnnotations set comment = 'computer' where itemID = 52;
         update items set version = 6 where itemID = 52;`,
      );
      yield* service.editTextField("comment", "C94NJNYG", "mine");
      yield* service.submitTextField("comment", "C94NJNYG");
      const made = yield* service.createAnnotation("RGRPDF24", DRAFT);
      const other = made.kind === "created" ? made.annotationKey : "";

      const { reads: source } = yield* ZoteroReads.pipe(
        Effect.provide(online.reads),
      );
      const AttachmentSources = vi.fn(source.AttachmentSources);
      const { changes } = yield* libraryOf(
        {
          ...online,
          reads: Layer.succeed(
            ZoteroReads,
            stubService<ZoteroReads["Service"]>("ZoteroReads", {
              reads: {
                ...source,
                AttachmentSources:
                  AttachmentSources as typeof source.AttachmentSources,
              },
            }),
          ),
        },
        KNOWN,
      );
      const states = yield* Queue.unbounded<UnsentLibraryState>();
      yield* Effect.forkScoped(
        Stream.runForEach(changes, (state) => Queue.offer(states, state)),
      );
      expect((yield* Queue.take(states)).toDecide).toMatchObject([
        { annotationKeys: ["C94NJNYG"] },
      ]);
      yield* service.editTextField("comment", other);
      for (const comment of ["t", "ty", "typ"]) {
        yield* service.editTextField("comment", other, comment);
        yield* TestClock.adjust("100 millis");
      }
      expect(AttachmentSources).toHaveBeenCalledOnce();
    }),
);

const editedGroup = Effect.fnUntraced(function* () {
  const online = yield* onlineRepository({
    group: { createdBy: {}, userID: USER_ID },
    knownAccess: {
      userID: USER_ID,
      library: null,
      groups: { [GROUP_ID]: "edit" },
    },
  });
  yield* online.service.hold([GROUP_ATTACHMENT]);
  yield* online.service.read(GROUP_ATTACHMENT);
  return online;
});

it.effect("counts again when only the access changes", () =>
  Effect.gen(function* () {
    const online = yield* editedGroup();
    yield* online.service.patchComment(`C94NJNYGg${GROUP_ID}`, "mine");
    const { changes } = yield* libraryOf(online, KNOWN);
    const states = yield* Queue.unbounded<UnsentLibraryState>();
    yield* Effect.forkScoped(
      Stream.runForEach(changes, (state) => Queue.offer(states, state)),
    );
    const summary = Effect.map(Queue.take(states), (state) => state.summary);
    (yield* expected(summary)).toMatchObject({ waiting: 1, decisions: 0 });
    yield* online.onlineLibrary.checkAccess;
    (yield* expected(summary)).toMatchObject({ waiting: 0, decisions: 1 });
  }),
);

it.effect(
  "names each annotation of a left group by its words, and discards only the one that the question shows",
  () =>
    Effect.gen(function* () {
      const online = yield* editedGroup();
      const { service, zotero, onlineLibrary, disk } = online;
      zotero.network.connected = false;
      const made: string[] = [];
      for (const comment of ["First note", "Second note", ""]) {
        const outcome = yield* service.createAnnotation(GROUP_ATTACHMENT, {
          ...DRAFT,
          type: comment ? "note" : "ink",
          text: "",
          comment,
          pageLabel: "7",
        });
        if (outcome.kind === "created") made.push(outcome.annotationKey);
      }
      zotero.api.leaveGroup(GROUP_ID);
      zotero.network.connected = true;
      yield* onlineLibrary.checkAccess;
      yield* TestClock.adjust("10 seconds");
      yield* online.sync(
        6,
        `delete from itemAnnotations; delete from itemAttachments;
         delete from items where libraryID = 2;
         delete from groups; delete from libraries where libraryID = 2;`,
      );

      const { changes, open } = yield* libraryOf(online, KNOWN);
      const [state] = yield* Stream.runCollect(Stream.take(changes, 1));
      expect(state).toMatchObject({
        summary: { waiting: 0, notAllowed: 3, decisions: 0 },
        toDecide: [
          { label: "First note", annotationKeys: [made[0]] },
          { label: "Second note", annotationKeys: [made[1]] },
          { label: "Ink · Page 7", annotationKeys: [made[2]] },
        ],
      });
      const second = state!.toDecide[1]!;
      const target = {
        attachmentKey: second.attachmentKey,
        annotationKey: second.annotationKeys[0],
      };
      const left = () => disk.records().map(({ key }) => key);
      for (const yes of [false, true]) {
        expect(left()).toEqual(made);
        using question = answerConfirmation(yes);
        yield* open(target);
        expect(question.opened).toHaveBeenCalledOnce();
      }
      expect(left()).toEqual([made[0], made[2]]);
    }),
);

it.effect("asks again when the user typed on during the question", () =>
  Effect.gen(function* () {
    const online = yield* editedGroup();
    const { service, zotero, onlineLibrary, disk } = online;
    zotero.network.connected = false;
    const made = yield* service.createAnnotation(GROUP_ATTACHMENT, {
      ...DRAFT,
      type: "note",
      text: "",
      comment: "First",
    });
    const annotationKey = made.kind === "created" ? made.annotationKey : "";
    yield* service.editTextField("comment", annotationKey);
    zotero.api.leaveGroup(GROUP_ID);
    yield* onlineLibrary.checkAccess;
    yield* online.sync(
      6,
      `delete from itemAnnotations; delete from itemAttachments;
       delete from items where libraryID = 2;
       delete from groups; delete from libraries where libraryID = 2;`,
    );
    const { open } = yield* libraryOf(online, KNOWN);

    const context = yield* Effect.context<never>();
    const type = Effect.runSyncWith(context);
    using question = answerConfirmation(true);
    const answersYes = question.opened.getMockImplementation()!;
    const asked: (string | null)[] = [];
    question.opened.mockImplementation(function (this: ConfirmationModal) {
      asked.push(this.contentEl.textContent);
      if (asked.length > 1) return this.close();
      type(service.editTextField("comment", annotationKey, "First and later"));
      answersYes.call(this);
    });
    yield* open({ attachmentKey: GROUP_ATTACHMENT, annotationKey });

    expect(asked).toEqual([
      expect.not.stringContaining("later"),
      expect.stringContaining("First and later"),
    ]);
    yield* TestClock.adjust("500 millis");
    expect(disk.records()).toMatchObject([
      { wish: { changes: { comment: { to: "First and later" } } } },
    ]);
  }),
);

const removeGroup = `
  delete from itemAnnotations; delete from itemAttachments;
  delete from items where libraryID = 2;
  delete from groups; delete from libraries where libraryID = 2;`;

it.effect("names the tags of an annotation with no other words", () =>
  Effect.gen(function* () {
    const online = yield* editedGroup();
    const { service, zotero, onlineLibrary } = online;
    zotero.network.connected = false;
    const made = yield* service.createAnnotation(GROUP_ATTACHMENT, {
      ...DRAFT,
      type: "note",
      text: "",
      comment: "",
    });
    const annotationKey = made.kind === "created" ? made.annotationKey : "";
    yield* service.editTags(annotationKey, ["methods", "to read"]);
    yield* service.submitTags(annotationKey);
    zotero.api.leaveGroup(GROUP_ID);
    yield* onlineLibrary.checkAccess;
    yield* online.sync(6, removeGroup);
    const { open } = yield* libraryOf(online, KNOWN);
    using question = answerConfirmation(false);
    let asked: string | null = null;
    question.opened.mockImplementation(function (this: ConfirmationModal) {
      asked = this.contentEl.textContent;
      this.close();
    });
    yield* open({ attachmentKey: GROUP_ATTACHMENT, annotationKey });

    expect(asked).toContain("methods, to read");
  }),
);

const removePdf = "delete from itemAttachments where itemID = 47";

const inMyLibrary = Effect.fnUntraced(function* () {
  const online = yield* onlineRepository({
    knownAccess: {
      userID: USER_ID,
      library: { access: "edit", notes: true },
      groups: {},
    },
  });
  yield* online.service.hold(["RGRPDF24"]);
  yield* online.service.read("RGRPDF24");
  return { online, attachmentKey: "RGRPDF24", annotationKey: "C94NJNYG" };
});

const aQuestion = Effect.gen(function* () {
  const made = yield* inMyLibrary();
  const { service, zotero } = made.online;
  zotero.library.updateItem(made.annotationKey, {
    annotationComment: "computer",
  });
  yield* service.patchComment(made.annotationKey, "mine");
  yield* TestClock.adjust("10 seconds");
  return made;
});

const noPermission = Effect.gen(function* () {
  const made = yield* inMyLibrary();
  const { service, zotero, onlineLibrary } = made.online;
  zotero.give({ user: { library: true, write: false } });
  yield* service.patchComment(made.annotationKey, "mine");
  yield* onlineLibrary.checkAccess;
  yield* TestClock.adjust("10 seconds");
  return made;
});

const readOnlyGroup = Effect.gen(function* () {
  const online = yield* editedGroup();
  const annotationKey = `C94NJNYGg${GROUP_ID}`;
  yield* online.service.patchComment(annotationKey, "mine");
  yield* online.onlineLibrary.checkAccess;
  yield* TestClock.adjust("10 seconds");
  return { online, attachmentKey: GROUP_ATTACHMENT, annotationKey };
});

it.effect.each([
  ["a question", aQuestion],
  ["no permission to edit", noPermission],
  ["a group that is read-only", readOnlyGroup],
] as const)(
  "lists an annotation whose PDF is gone, and lets the user give it up: %s",
  ([, stuck]) =>
    Effect.gen(function* () {
      const { online, ...target } = yield* stuck;
      yield* online.sync(6, removePdf);
      const access = yield* online.onlineLibrary.access;
      const { changes, open } = yield* libraryOf(online, access);
      const [state] = yield* Stream.runCollect(Stream.take(changes, 1));
      expect(state).toMatchObject({
        toDecide: [{ label: "mine", annotationKeys: [target.annotationKey] }],
      });
      using question = answerConfirmation(true);
      yield* open(target);
      expect(question.opened).toHaveBeenCalledOnce();
      expect(online.disk.records()).toEqual([]);
    }),
);

it.effect("offers to connect again where the key lost My Library", () =>
  Effect.gen(function* () {
    const { online, ...target } = yield* inMyLibrary();
    online.zotero.give({ groups: { all: { library: true, write: true } } });
    yield* online.service.patchComment(target.annotationKey, "mine");
    yield* online.onlineLibrary.checkAccess;
    yield* online.sync(6, removePdf);
    const access = yield* online.onlineLibrary.access;
    const asked: string[] = [];
    const { open, changes } = yield* libraryOf(online, access, { asked });
    const [state] = yield* Stream.runCollect(Stream.take(changes, 1));
    const { unsent } = yield* online.service.annotationState(
      target.annotationKey,
    );
    expect(state?.access).toEqual(accessPrompt(unsent!));
    using question = answerConfirmation("beside");
    yield* open(target);
    expect(question.opened).toHaveBeenCalledOnce();
    expect(asked).toEqual(["askAccess"]);
    expect(online.disk.records()).toHaveLength(1);
  }),
);

it.effect("tells the answer to the access that the question asks for", () =>
  Effect.gen(function* () {
    const { online, ...target } = yield* noPermission;
    yield* online.sync(6, removePdf);
    const access = yield* online.onlineLibrary.access;
    const library = yield* libraryOf(online, access);
    const answer = { kind: "known", access: READ_ONLY } as const;
    const notifier = testNotifier();
    yield* Layer.build(
      layerCapabilityNotices({
        openEditingSettings: () => {},
        cardShown: () => false,
        online: {
          followAccess: Effect.void,
          askAccess: (answered) => answered(answer),
          view: Effect.succeed({
            status: {
              kind: "running",
              fromAccount: true,
              sync: {} as WebSyncStatus,
              account: "ada",
              serverSchemaVersion: null,
            },
          }),
        },
      }).pipe(
        Layer.provide([
          notifier.layer,
          Layer.succeed(UnsentLibrary, library),
          Layer.succeed(AnnotationRepository, online.service),
          Layer.mock(ZoteroLocalApi, {
            writeRefusals: Stream.never,
            serverChanges: Stream.never,
            writeRefusalsRetired: Stream.never,
          }),
        ]),
      ),
    );
    using _question = answerConfirmation("beside");
    yield* library.open(target);
    yield* TestClock.adjust("1 second");
    const titles = notifier.notices.map(
      ({ messages }) => noticeContentOf(messages[0]).title,
    );
    expect(titles).toContain(onlineAccessNotice(answer).title);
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
      const [record] = online.disk.records();
      const beside = yield* onlineRepository({
        disk: deviceDisk([record!, { ...record!, target: 7 }]),
      });
      const { changes } = yield* libraryOf(beside, KNOWN);
      const [state] = yield* Stream.runCollect(Stream.take(changes, 1));
      expect(state).toMatchObject({
        summary: { waiting: 1 },
        elsewhere: [{ target: 7, count: 1 }],
      });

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

const localOf = Effect.fnUntraced(function* (
  records: readonly UnsentAnnotation[],
) {
  const online = yield* onlineRepository({ disk: deviceDisk(records) });
  let serverID: string | null = "ThisComputer";
  const events = yield* PubSub.unbounded<ZoteroReadsEvent>();
  const zoteroReads = {
    events: Stream.fromPubSub(events),
    reads: stubService<ZoteroReads["Service"]["reads"]>("ZoteroReadsApi", {
      DatabaseIdentity: (() =>
        Effect.sync(() => ({
          userID: null,
          localUserKey: null,
          serverID,
        }))) as ZoteroReads["Service"]["reads"]["DatabaseIdentity"],
    }),
  };
  const present = presentLocalZotero({ authorize: Effect.never }, zoteroReads);
  const library = yield* libraryOf(online, KNOWN, { present });
  return {
    ...library,
    disk: online.disk,
    openZotero10Database: Effect.suspend(() => {
      serverID = null;
      return PubSub.publish(events, { _tag: "changed" });
    }),
  };
});

const unsentComment = Effect.gen(function* () {
  const { online, annotationKey } = yield* inMyLibrary();
  online.zotero.network.connected = false;
  yield* online.service.patchComment(annotationKey, "mine");
  return online.disk.records()[0]!;
});

const savedComment = Effect.gen(function* () {
  const { online, annotationKey } = yield* inMyLibrary();
  yield* online.service.patchComment(annotationKey, "mine");
  yield* TestClock.adjust("10 seconds");
  return online.disk.records()[0]!;
});

it.effect(
  "counts what each other Zotero does not have, and discards only what waits for the chosen one",
  () =>
    Effect.gen(function* () {
      const record = yield* unsentComment;
      const saved = yield* savedComment;
      const { changes, left, discard, disk } = yield* localOf([
        { ...record, target: "ThisComputer" },
        { ...record, target: "OtherDatabase" },
        { ...record, target: "OtherDatabase", key: "SECOND01" },
        { ...record, target: USER_ID },
        { ...saved, target: 7 },
      ]);
      const now = Effect.map(
        Stream.runCollect(Stream.take(changes, 1)),
        ([state]) => state,
      );
      (yield* expected(now)).toMatchObject({
        source: "file",
        summary: { waiting: 1 },
        elsewhere: [
          { target: "OtherDatabase", count: 2 },
          { target: USER_ID, count: 1 },
        ],
      });
      (yield* expected(left)).toMatchObject({ count: 0 });

      for (const [yes, records] of [
        [false, 5],
        [true, 3],
      ] as const) {
        using question = answerConfirmation(yes);
        yield* discard("OtherDatabase");
        expect(question.opened).toHaveBeenCalledOnce();
        expect(disk.records()).toHaveLength(records);
      }
      (yield* expected(now)).toMatchObject({
        summary: { waiting: 1 },
        elsewhere: [{ target: USER_ID, count: 1 }],
      });
    }),
);

it.effect(
  "counts for the earlier database after a switch of the database",
  () =>
    Effect.gen(function* () {
      const record = yield* unsentComment;
      const { changes, openZotero10Database } = yield* localOf([
        { ...record, target: "ThisComputer" },
      ]);
      const states = yield* Queue.unbounded<UnsentLibraryState>();
      yield* Effect.forkScoped(
        Stream.runForEach(changes, (state) => Queue.offer(states, state)),
      );
      (yield* expected(Queue.take(states))).toMatchObject({
        summary: { waiting: 1 },
      });
      yield* openZotero10Database;
      (yield* expected(Queue.take(states))).toMatchObject({
        summary: { waiting: 0 },
        elsewhere: [{ target: "ThisComputer", count: 1 }],
      });
    }),
);

it.effect(
  "counts what waits for this computer when the online account is not known yet",
  () =>
    Effect.gen(function* () {
      const record = yield* unsentComment;
      const online = yield* onlineRepository({
        disk: deviceDisk([{ ...record, target: "ThisComputer" }]),
      });
      const { changes, left } = yield* libraryOf(online, { kind: "unknown" });
      const [state] = yield* Stream.runCollect(Stream.take(changes, 1));
      expect(state).toMatchObject({
        source: "web-api",
        summary: { waiting: 0 },
        elsewhere: [{ target: "ThisComputer", count: 1 }],
      });
      (yield* expected(left)).toMatchObject({ count: 0 });
    }),
);
