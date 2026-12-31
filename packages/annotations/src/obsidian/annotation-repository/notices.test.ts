import type { AccessRefusal } from "#core/unsent-annotation/delivery.ts";
import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { expect, vi } from "vitest";

import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import type { RecordedNotice } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import type { NoticeAction } from "@zotlit/obsidian-kit/notice.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
// @vitest-environment happy-dom
import type {
  AccessPrompt,
  AnnotationAsking,
  PaperToDecide,
} from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import type { LocalApiResult } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import type { WebSyncStatus } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import type { EditingCapability } from "./capability.ts";
import type { ClosedEdit, TextFieldDraft, UnsentStatus } from "./core/model.ts";
import type { CapabilityNoticePorts, PopupQuestion } from "./notices.ts";
import { CapabilityNotices, layerCapabilityNotices } from "./notices.ts";
import { AnnotationRepository } from "./service.ts";
import type { QuestionState, WriteConflict } from "./write.ts";

import { cooldownFailureOf } from "#__fixtures__/annotation-repository/capability.ts";
import { conflictPanel } from "#obsidian/annot-view/card-conflict.ts";

const ATTACHMENT = "ABCD2345";
const ANNOTATION = "EFGH2345";
const CLOSED: EditingCapability = {
  kind: "read-only",
  reason: "zotero-unavailable",
};
const REFUSED: UnsentStatus = {
  kind: "refused",
  refusal: { kind: "no-write-access" },
  wish: "save",
  onlyCopy: true,
  mayHaveArrived: false,
};
const CONFLICT: QuestionState = {
  kind: "conflict",
  conflict: {} as WriteConflict,
};

function actionOf(notice: RecordedNotice): NoticeAction | null {
  return noticeContentOf(notice.messages[0]).actions?.[0] ?? null;
}

function drawn(notice: RecordedNotice) {
  return {
    title: noticeContentOf(notice.messages[0]).title,
    action: actionOf(notice)?.label ?? null,
    duration: notice.duration,
  };
}

function press(notice: RecordedNotice): void {
  actionOf(notice)!.run();
}

function seam(
  options: {
    authorize?: Effect.Effect<LocalApiResult<void>>;
    probe?: Effect.Effect<void>;
    cardShown?: boolean;
    online?: CapabilityNoticePorts["online"];
    toDecide?: readonly PaperToDecide[];
    access?: AccessPrompt & AnnotationAsking;
  } = {},
) {
  return Effect.gen(function* () {
    const ran: string[] = [];
    let capability: EditingCapability = CLOSED;
    let mutation: QuestionState = { kind: "idle" };
    let toDecide = options.toDecide ?? [];
    let unsent: UnsentStatus | null = null;
    let held: TextFieldDraft | null = null;
    const events = {
      capabilityChanges: testEvent<void>(),
      annotationChanged: testEvent<string>(),
      writeConflicts: testEvent<{
        annotationKey: string;
        attachmentKey: string;
        unsent?: UnsentStatus;
      }>(),
    };
    const notifier = testNotifier();
    const context = yield* Layer.build(
      layerCapabilityNotices({
        openEditingSettings: () => ran.push("open"),
        cardShown: () => options.cardShown ?? false,
        online: options.online ?? null,
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            notifier.layer,
            Layer.succeed(
              UnsentLibrary,
              UnsentLibrary.of({
                changes: Stream.fromEffect(
                  Effect.sync(() => ({
                    source: "file" as const,
                    summary: {
                      waiting: 0,
                      decisions: toDecide.length,
                      notAllowed: options.access ? 1 : 0,
                    },
                    elsewhere: [],
                    access: options.access ?? null,
                    toDecide,
                    condition: { kind: "ready" as const },
                  })),
                ),
                open: ({ annotationKey }) =>
                  Effect.sync(() => {
                    ran.push(`open ${annotationKey}`);
                  }),
                editAccessRequests: Stream.never,
                otherDataOpen: Stream.never,
                discard: () => Effect.void,
                left: Effect.succeed(null),
              }),
            ),
            Layer.mock(AnnotationRepository, {
              capabilityFor: () => Effect.sync(() => capability),
              mutationFor: () => Effect.sync(() => mutation),
              annotationState: () =>
                Effect.sync(() => ({
                  mutation,
                  unsent,
                  textDrafts: { comment: held, text: null },
                  tagDraft: null,
                  hidden: false,
                  gone: false,
                })),
              probe: options.probe ?? Effect.void,
              capabilityChanges: events.capabilityChanges.stream,
              annotationChanged: events.annotationChanged.stream,
              writeConflicts: events.writeConflicts.stream,
            }),
            Layer.mock(ZoteroLocalApi, {
              authorize:
                options.authorize ?? Effect.succeed({ value: undefined }),
            }),
          ),
        ),
      ),
    );
    return {
      notices: Context.get(context, CapabilityNotices),
      notifier,
      ran,
      events,
      shown: () => notifier.notices.map(drawn),
      titles: () => notifier.notices.map((notice) => drawn(notice).title),
      setCapability: (next: EditingCapability) => {
        capability = next;
      },
      setMutation: (next: QuestionState) => {
        mutation = next;
      },
      askAbout: (...annotationKeys: string[]) => {
        toDecide = annotationKeys.map((annotationKey) => ({
          label: "Ten Simple Rules",
          attachmentKey: ATTACHMENT,
          annotationKeys: [annotationKey],
        }));
      },
      nowUnsent: (next: UnsentStatus | null) => {
        unsent = next;
        events.annotationChanged.emit(ANNOTATION);
      },
      nowHeld: (next: TextFieldDraft | null) => {
        held = next;
        events.annotationChanged.emit(ANNOTATION);
      },
    };
  });
}

it.effect("re-checks Zotero before it opens the editing settings row", () =>
  Effect.gen(function* () {
    const ran: string[] = [];
    const answer = yield* Deferred.make<void>();
    const { notices, ran: opened } = yield* seam({
      probe: Effect.sync(() => ran.push("probe")).pipe(
        Effect.andThen(Deferred.await(answer)),
      ),
    });

    const gesture = yield* Effect.forkChild(notices.showEditingCapability(), {
      startImmediately: true,
    });
    expect(ran).toEqual(["probe"]);
    expect(opened).toEqual([]);

    yield* Deferred.succeed(answer, undefined);
    yield* Fiber.join(gesture);
    expect(opened).toEqual(["open"]);
  }).pipe(Effect.scoped),
);

function answering(...answers: LocalApiResult<void>[]) {
  const asked = { count: 0 };
  return Effect.map(
    seam({
      authorize: Effect.sync(() => {
        asked.count += 1;
        return answers.shift() ?? { value: undefined };
      }),
    }),
    (built) => ({ ...built, asked }),
  );
}

it.effect(
  "says to choose Always Allow after Allow, and asks again only from its button",
  () =>
    Effect.gen(function* () {
      const { notices, notifier, shown, asked } = yield* answering(
        { failure: { kind: "not-remembered" } },
        { value: undefined },
      );

      yield* notices.allowEditing();
      expect(shown()).toHaveLength(1);
      expect(asked.count).toBe(1);

      press(notifier.notices[0]!);
      expect(notifier.notices).toHaveLength(2);
      expect(notifier.notices[0]!.hidden).toBe(true);
      expect(asked.count).toBe(2);
    }).pipe(Effect.scoped),
);

it.effect(
  "asks Zotero on this computer from the notice of a mark that waits, and answers when Zotero lets no one ask yet",
  () =>
    Effect.gen(function* () {
      const { events, notifier, shown, asked } = yield* answering({
        failure: cooldownFailureOf(60),
      });
      events.writeConflicts.emit({
        annotationKey: ANNOTATION,
        attachmentKey: ATTACHMENT,
        unsent: REFUSED,
      });
      const { actions } = conflictPanel(REFUSED, null);
      expect(shown()).toMatchObject([{ action: actions[0]!.label }]);
      expect(asked.count).toBe(0);

      press(notifier.notices[0]!);
      expect(asked.count).toBe(1);
      expect(shown()).toHaveLength(2);
    }).pipe(Effect.scoped),
);

it.effect(
  "says a write conflict once while it stands on a card no view shows, and opens it",
  () =>
    Effect.gen(function* () {
      const built = yield* seam();
      built.askAbout(ANNOTATION);
      const conflict = { annotationKey: ANNOTATION, attachmentKey: ATTACHMENT };

      built.events.writeConflicts.emit(conflict);
      built.setMutation(CONFLICT);
      built.events.annotationChanged.emit(ANNOTATION);
      built.events.writeConflicts.emit(conflict);
      expect(built.notifier.notices).toHaveLength(1);

      press(built.notifier.notices[0]!);
      expect(built.ran).toEqual([`open ${ANNOTATION}`]);

      built.setMutation({ kind: "idle" });
      built.events.annotationChanged.emit(ANNOTATION);
      built.events.writeConflicts.emit(conflict);
      expect(built.notifier.notices).toHaveLength(2);
    }).pipe(Effect.scoped),
);

it.effect("leaves a write conflict to the view that shows its card", () =>
  Effect.gen(function* () {
    const built = yield* seam({ cardShown: true });

    built.events.writeConflicts.emit({
      annotationKey: ANNOTATION,
      attachmentKey: ATTACHMENT,
    });

    expect(built.notifier.notices).toEqual([]);
  }).pipe(Effect.scoped),
);

const ONLINE: CapabilityNoticePorts["online"] = {
  followAccess: Effect.void,
  askAccess: () => Effect.void,
  view: Effect.never,
};

it.effect(
  "names the paper of an open question one time at the start, and opens it there",
  () =>
    Effect.gen(function* () {
      const { notifier, ran } = yield* seam({
        online: ONLINE,
        toDecide: [
          {
            label: "Ten Simple Rules",
            attachmentKey: ATTACHMENT,
            annotationKeys: [ANNOTATION],
          },
        ],
      });

      expect(notifier.notices).toHaveLength(1);
      expect(noticeContentOf(notifier.notices[0]!.messages[0]).lines).toContain(
        "Ten Simple Rules",
      );
      press(notifier.notices[0]!);
      expect(ran).toEqual([`open ${ANNOTATION}`]);
    }).pipe(Effect.scoped),
);

it.effect("opens the paper that the notice names when several wait", () =>
  Effect.gen(function* () {
    const { notifier, ran } = yield* seam({
      online: ONLINE,
      toDecide: ["First paper", "Second paper"].map((label, index) => ({
        label,
        attachmentKey: `PDF0000${index}`,
        annotationKeys: [`MARK000${index}`],
      })),
    });

    expect(noticeContentOf(notifier.notices[0]!.messages[0]).lines).toContain(
      "First paper",
    );
    press(notifier.notices[0]!);
    expect(ran).toEqual(["open MARK0000"]);
  }).pipe(Effect.scoped),
);

it.effect("names and opens the annotation that now needs a decision", () =>
  Effect.gen(function* () {
    const { events, notifier, ran } = yield* seam({
      online: ONLINE,
      toDecide: ["First note", "Second note"].map((label, index) => ({
        label,
        attachmentKey: ATTACHMENT,
        annotationKeys: [`MARK000${index}`],
      })),
    });

    events.writeConflicts.emit({
      annotationKey: "MARK0001",
      attachmentKey: ATTACHMENT,
    });
    const notice = notifier.notices.at(-1)!;
    expect(noticeContentOf(notice.messages[0]).lines).toContain("Second note");
    press(notice);
    expect(ran).toEqual(["open MARK0001"]);
  }).pipe(Effect.scoped),
);

it.effect("leaves an online question to the popup that shows it", () =>
  Effect.gen(function* () {
    const { askAbout, events, notices, notifier } = yield* seam({
      online: ONLINE,
    });
    askAbout(ANNOTATION, "OTHER001");
    yield* notices.leaveQuestionsToPopup((annotationKey) =>
      annotationKey === ANNOTATION ? "shown" : null,
    );

    events.writeConflicts.emit({
      annotationKey: ANNOTATION,
      attachmentKey: ATTACHMENT,
    });
    expect(notifier.notices).toEqual([]);
    events.writeConflicts.emit({
      annotationKey: "OTHER001",
      attachmentKey: ATTACHMENT,
    });
    expect(notifier.notices).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect(
  "asks for edit access after the comment, and a question at once",
  () =>
    Effect.gen(function* () {
      const { askAbout, events, notices, notifier } = yield* seam({
        online: ONLINE,
      });
      askAbout(ANNOTATION);
      yield* notices.leaveQuestionsToPopup(() => "after-comment");
      const refuse = (refusal: AccessRefusal) => {
        events.writeConflicts.emit({
          annotationKey: ANNOTATION,
          attachmentKey: ATTACHMENT,
          unsent: { ...REFUSED, refusal },
        });
      };

      refuse({ kind: "no-write-access" });
      expect(notifier.notices).toEqual([]);
      refuse({ kind: "library-read-only" });
      expect(notifier.notices).toHaveLength(1);
    }).pipe(Effect.scoped),
);

it.effect.each<AccessRefusal["kind"]>(["no-write-access", "my-library-lost"])(
  "gives the reason and the way on of the card in the notice (%s)",
  (kind) =>
    Effect.gen(function* () {
      const { events, shown } = yield* seam({ online: ONLINE });
      const unsent: UnsentStatus = { ...REFUSED, refusal: { kind } };
      events.writeConflicts.emit({
        annotationKey: ANNOTATION,
        attachmentKey: ATTACHMENT,
        unsent,
      });
      const { prompt, actions } = conflictPanel(unsent, null);
      expect(shown()).toMatchObject([
        { title: prompt, action: actions[0]!.label },
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "asks for edit access at the start when annotations wait for it",
  () =>
    Effect.gen(function* () {
      const { notifier, ran } = yield* seam({
        online: {
          ...ONLINE,
          view: Effect.succeed({ status: { kind: "starting" } }),
        },
        toDecide: [],
        access: {
          reason: "The library is lost.",
          action: "Connect",
          annotationKey: ANNOTATION,
        },
      });

      expect(notifier.notices.map(drawn)).toMatchObject([
        { title: "The library is lost.", action: "Connect" },
      ]);
      press(notifier.notices[0]!);
      expect(ran).toEqual(["open"]);
    }).pipe(Effect.scoped),
);

it.effect.each<[boolean, string]>([
  [true, "ask"],
  [false, "open"],
])(
  "asks for edit access from the first annotation, and shows the steps for an own key (account: %s)",
  ([fromAccount, expected]) =>
    Effect.gen(function* () {
      const steps: string[] = [];
      const { events, notifier, ran } = yield* seam({
        online: {
          followAccess: Effect.void,
          askAccess: (answered) =>
            Effect.andThen(
              Effect.sync(() => steps.push("ask")),
              answered({
                kind: "known",
                access: { userID: 42, library: null, groups: { 7: "edit" } },
              }),
            ),
          view: Effect.succeed({
            status: {
              kind: "running",
              fromAccount,
              sync: {} as WebSyncStatus,
              account: "ada",
              serverSchemaVersion: null,
            },
          }),
        },
      });
      events.writeConflicts.emit({
        annotationKey: ANNOTATION,
        attachmentKey: ATTACHMENT,
        unsent: REFUSED,
      });
      expect(notifier.notices).toHaveLength(1);
      press(notifier.notices[0]!);
      expect([...steps, ...ran]).toEqual([expected]);
      expect(notifier.notices).toHaveLength(fromAccount ? 2 : 1);
    }).pipe(Effect.scoped),
);

it.effect(
  "asks for the group of the unsent change, first and from the button of the answer",
  () =>
    Effect.gen(function* () {
      const groups: (number | null | undefined)[] = [];
      const { events, notifier } = yield* seam({
        online: {
          ...ONLINE,
          askAccess: (answered, asked) =>
            Effect.andThen(
              Effect.sync(() => groups.push(asked?.groupID)),
              answered({
                kind: "known",
                access: {
                  userID: 42,
                  library: { access: "edit", notes: true },
                  groups: {},
                },
              }),
            ),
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
      });
      events.writeConflicts.emit({
        annotationKey: `${ANNOTATION}g7`,
        attachmentKey: `${ATTACHMENT}g7`,
        unsent: { ...REFUSED, refusal: { kind: "group-lost" } },
      });
      press(notifier.notices[0]!);
      press(notifier.notices[1]!);
      expect(groups).toEqual([7, 7]);
    }).pipe(Effect.scoped),
);

const WAITING: UnsentStatus = {
  kind: "waiting",
  since: 0,
  onlyCopy: true,
  mayHaveArrived: false,
};
const READ_ONLY: UnsentStatus = {
  ...REFUSED,
  refusal: { kind: "library-read-only" },
};
const WORDS = "My words. ".repeat(40).trim();
const closedAs = (status: UnsentStatus): ClosedEdit => ({
  kind: "waiting",
  text: WORDS,
  status,
});

it.effect(
  "shows the words of a closed field that Zotero refused until Zotero has them",
  () =>
    Effect.gen(function* () {
      const { notices, notifier, shown, nowUnsent } = yield* seam();
      yield* notices.tellClosedEdit(ANNOTATION, { kind: "saved" });
      yield* notices.tellClosedEdit(ANNOTATION, closedAs(WAITING));
      expect(shown()).toEqual([]);

      yield* notices.tellClosedEdit(ANNOTATION, closedAs(REFUSED));
      const [notice] = notifier.notices;
      expect(notice!.duration).toBe(0);

      nowUnsent(WAITING);
      expect(notice!.hidden).toBe(false);
      nowUnsent(null);
      expect(notice!.hidden).toBe(true);
    }).pipe(Effect.scoped),
);

it.effect(
  "opens the annotation whose words Zotero refused from the message of its closed field",
  () =>
    Effect.gen(function* () {
      const { notices, notifier, ran } = yield* seam({
        toDecide: [
          {
            label: "Paper",
            attachmentKey: ATTACHMENT,
            annotationKeys: ["MARK0000", ANNOTATION],
          },
        ],
      });
      yield* notices.tellClosedEdit(ANNOTATION, closedAs(READ_ONLY));

      const { actions } = noticeContentOf(notifier.notices.at(-1)!.messages[0]);
      actions!.at(-1)!.run();

      expect(ran).toEqual([`open ${ANNOTATION}`]);
    }).pipe(Effect.scoped),
);

it.effect(
  "shows the words of a closed field until the device could store them",
  () =>
    Effect.gen(function* () {
      const { notices, notifier, nowHeld } = yield* seam();
      const reason = { kind: "not-stored" } as const;
      yield* notices.tellClosedEdit(ANNOTATION, {
        kind: "not-kept",
        text: WORDS,
        reason,
      });
      const [notice] = notifier.notices;

      nowHeld({
        annotationKey: ANNOTATION,
        attachmentKey: ATTACHMENT,
        baseline: "",
        text: WORDS,
        state: { kind: "failed", failure: reason },
      });
      expect(notice!.hidden).toBe(false);
      nowHeld(null);
      expect(notice!.hidden).toBe(true);
    }).pipe(Effect.scoped),
);

it.effect(
  "tells after the close about a refusal that came while the user still typed",
  () =>
    Effect.gen(function* () {
      const { events, notices, notifier, nowUnsent } = yield* seam();
      let popup: PopupQuestion = "after-comment";
      yield* notices.leaveQuestionsToPopup(() => popup);
      events.writeConflicts.emit({
        annotationKey: ANNOTATION,
        attachmentKey: ATTACHMENT,
        unsent: REFUSED,
      });

      popup = null;
      yield* notices.tellClosedEdit(ANNOTATION, closedAs(WAITING));
      expect(notifier.notices).toEqual([]);
      nowUnsent(READ_ONLY);
      events.writeConflicts.emit({
        annotationKey: ANNOTATION,
        attachmentKey: ATTACHMENT,
        unsent: READ_ONLY,
      });

      const copied = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockResolvedValue();
      expect(notifier.notices).toHaveLength(1);
      press(notifier.notices[0]!);
      expect(copied).toHaveBeenCalledExactlyOnceWith(WORDS);
    }).pipe(Effect.scoped),
);

it.effect.each([
  { popup: "closes", leaves: null, told: 1 },
  { popup: "stays", leaves: "shown", told: 0 },
] as const)(
  "tells about a refusal when the popup $popup after the press that left its field",
  ({ leaves, told }) =>
    Effect.gen(function* () {
      const { notices, notifier } = yield* seam();
      let popup: PopupQuestion = "shown";
      yield* notices.leaveQuestionsToPopup(() => popup);

      const telling = yield* Effect.forkChild(
        notices.tellClosedEdit(ANNOTATION, closedAs(REFUSED)),
      );
      yield* Effect.yieldNow;
      popup = leaves;
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(telling);

      expect(notifier.notices).toHaveLength(told);
    }).pipe(Effect.scoped),
);
