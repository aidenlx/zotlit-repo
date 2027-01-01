import {
  Clock,
  Context,
  Duration,
  Effect,
  FiberSet,
  Layer,
  Stream,
} from "effect";

import { LiveRegion } from "@zotlit/obsidian-kit/live-region.ts";
import type {
  NoticeAction,
  NoticeContent,
} from "@zotlit/obsidian-kit/notice.ts";
import type { NoticeHandle } from "@zotlit/obsidian-kit/notifier.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import { dateTimeClock } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { AskedLibrary } from "@zotlit/plugin-services/core/library-source/access.ts";
import type { LibrarySourceView } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import type { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type {
  AccessPrompt,
  AnnotationAsking,
  UnsentLibraryState,
} from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { AccessNotice, CapabilityNotice } from "./capability-notices.ts";
import {
  allowEditingNotice,
  accessNotice,
  CapabilityNoticeLedger,
  closedEditNews,
  decisionNotice,
  onlineAccessNotice,
  otherDataNotice,
} from "./capability-notices.ts";
import type { EditingCapability } from "./capability.ts";
import type { ClosedEdit, UnsentStatus } from "./core/model.ts";
import { AnnotationRepository } from "./service.ts";

import {
  accessLabel,
  accessPrompt,
} from "#obsidian/annot-view/card-conflict.ts";
import { copyHelp } from "#obsidian/annot-view/card-verbs.ts";
import { copiedText } from "#obsidian/annot-view/copied-text.ts";

const NOTICE_DURATION_MS = 10_000;
const SHOWN_TEXT_LENGTH = 200;
const POPUP_CLOSES_WITHIN = Duration.millis(500);

export function capabilityNoticeMessage(
  { title, lines, action }: CapabilityNotice,
  runAction: () => void,
): NoticeContent {
  return {
    title,
    lines,
    ...(action === null
      ? {}
      : { actions: [{ label: action, run: runAction }] }),
  };
}

export type PopupQuestion = "shown" | "after-comment" | null;

export class CapabilityNotices extends Context.Service<
  CapabilityNotices,
  {
    allowEditing(annotationKey?: string): Effect.Effect<void>;
    readonly askOnlineAccess: Effect.Effect<void, Error>;
    showEditingCapability(annotationKey?: string): Effect.Effect<void>;
    readonly leaveQuestionsToPopup: (
      questionInPopup: (annotationKey: string) => PopupQuestion,
    ) => Effect.Effect<void>;
    reportBlockedGesture(attachmentKey: string): Effect.Effect<void>;
    tellClosedEdit(
      annotationKey: string,
      closed: ClosedEdit,
    ): Effect.Effect<void>;
  }
>()("zotlit/annotation-repository/CapabilityNotices") {}

export interface CapabilityNoticePorts {
  readonly openEditingSettings: () => void;
  readonly cardShown: (annotationKey: string) => boolean;
  readonly online:
    | (Pick<LibrarySource["Service"], "askAccess" | "followAccess"> & {
        readonly view: Effect.Effect<Pick<LibrarySourceView, "status">>;
      })
    | null;
  readonly liveRegion?: () => Pick<LiveRegion, "say"> & Disposable;
}

export function layerCapabilityNotices(
  ports: CapabilityNoticePorts,
): Layer.Layer<
  CapabilityNotices,
  never,
  AnnotationRepository | ZoteroLocalApi | Notifier | UnsentLibrary
> {
  return Layer.effect(
    CapabilityNotices,
    Effect.gen(function* () {
      const repository = yield* AnnotationRepository;
      const api = yield* ZoteroLocalApi;
      const notifier = yield* Notifier;
      const clock = yield* Clock.Clock;
      const now = dateTimeClock(clock);
      const ledger = new CapabilityNoticeLedger(now);
      const run = yield* FiberSet.makeRuntime<never>();

      const show = Effect.fnUntraced(function* (
        notice: CapabilityNotice,
        action: Effect.Effect<void>,
      ) {
        return yield* notifier.show(
          capabilityNoticeMessage(notice, () => {
            run(action);
          }),
          { duration: notice.durationMs ?? NOTICE_DURATION_MS },
        );
      });
      let question: NoticeHandle | null = null;
      let questionInPopup = (_annotationKey: string): PopupQuestion => null;
      const closedWords = new Map<string, string>();
      let message: { annotationKey: string; notice: NoticeHandle } | null =
        null;
      const liveRegion = yield* Effect.acquireDisposable(
        Effect.sync(ports.liveRegion ?? (() => new LiveRegion())),
      );
      const openEditingSettings = Effect.sync(() =>
        ports.openEditingSettings(),
      );

      const authorizeLocally: Effect.Effect<void> = Effect.gen(function* () {
        const authorizeResult = yield* api.authorize;
        const notice = allowEditingNotice(authorizeResult, now());
        if (notice) yield* show(notice, allowEditing());
      });
      const askOnlineAccess = Effect.fn("CapabilityNotices.askOnlineAccess")(
        function* (asked: AskedLibrary | null) {
          yield* (
            ports.online?.askAccess(
              (access) => showAccess(onlineAccessNotice(access, asked)),
              asked,
            ) ?? Effect.void
          );
        },
      );
      const allowOnline = (
        { view }: NonNullable<typeof ports.online>,
        asked: AskedLibrary | null,
      ) =>
        Effect.gen(function* () {
          const { status } = yield* view;
          if (status.kind !== "running" || !status.fromAccount)
            return yield* openEditingSettings;
          yield* askOnlineAccess(asked).pipe(
            Effect.catch((error) =>
              Effect.andThen(
                Effect.logWarning("The account page did not open", error),
                openEditingSettings,
              ),
            ),
          );
        });
      const allowLibrary = (asked: AskedLibrary | null): Effect.Effect<void> =>
        ports.online ? allowOnline(ports.online, asked) : authorizeLocally;
      const showAccess = (notice: AccessNotice) =>
        show(notice, allowLibrary(notice.asked));
      const allowEditing: (annotationKey?: string) => Effect.Effect<void> =
        Effect.fn("CapabilityNotices.allowEditing")((annotationKey) =>
          allowLibrary(annotationKey ? parseIndexedKey(annotationKey) : null),
        );
      if (ports.online) yield* Effect.forkScoped(ports.online.followAccess);

      yield* forkEach(repository.capabilityChanges, () =>
        Effect.gen(function* () {
          const entries = yield* Effect.forEach(
            ledger.openEpisodes(),
            (attachmentKey) =>
              Effect.map(
                repository.capabilityFor(attachmentKey),
                (capability) => [attachmentKey, capability] as const,
              ),
            { concurrency: 1 },
          );
          ledger.refresh(new Map(entries));
        }),
      );
      const tellBlocked = Effect.fnUntraced(function* (
        attachmentKey: string,
        capability: EditingCapability,
      ) {
        const notice = ledger.blockedGesture(attachmentKey, capability);
        if (!notice) return;
        yield* Effect.logDebug("An edit gesture met a block").pipe(
          Effect.annotateLogs({ attachmentKey, capability }),
        );
        yield* show(notice, openEditingSettings);
      });
      const askPermission = Effect.fnUntraced(function* (
        prompt: AccessPrompt & AnnotationAsking,
      ) {
        if (question) yield* question.hide;
        question = yield* showAccess(accessNotice(prompt));
      });
      const library = yield* UnsentLibrary;
      const known = library.changes.pipe(
        Stream.filter(({ summary }) => summary !== null),
        Stream.take(1),
      );
      const tellDecisions = (
        { summary, toDecide }: UnsentLibraryState,
        asked?: { annotationKey: string },
      ) => {
        const paper = asked
          ? toDecide.find(({ annotationKeys }) =>
              annotationKeys.includes(asked.annotationKey),
            )
          : toDecide[0];
        if (!summary || !paper) return Effect.void;
        return show(
          decisionNotice({
            count: summary.decisions,
            papers: toDecide.length,
            paperTitle: paper.label,
          }),
          library.open({
            attachmentKey: paper.attachmentKey,
            annotationKey: asked?.annotationKey ?? paper.annotationKeys[0],
          }),
        );
      };
      yield* forkEach(known, (state) =>
        state.summary?.decisions === 0 && state.access
          ? askPermission(state.access)
          : tellDecisions(state),
      );
      yield* forkEach(repository.writeConflicts, (conflict) =>
        Effect.gen(function* () {
          const { annotationKey } = conflict;
          if (ports.cardShown(annotationKey)) return;
          const inPopup = questionInPopup(annotationKey);
          if (inPopup === "shown") return;
          if (closedWords.has(annotationKey)) return;
          if (message?.annotationKey === annotationKey) return;
          const prompt = conflict.unsent && accessPrompt(conflict.unsent);
          if (prompt) {
            if (inPopup === null)
              yield* askPermission({ ...prompt, annotationKey });
            return;
          }
          if (!ledger.conflictOffScreen(annotationKey)) return;
          yield* Effect.logDebug(
            "A write conflict stands on a card no view shows",
          ).pipe(Effect.annotateLogs({ annotationKey }));
          yield* Stream.runForEach(known, (state) =>
            tellDecisions(state, conflict),
          );
        }),
      );
      const showAnnotation = (annotationKey: string) =>
        Stream.runForEach(known, ({ toDecide }) => {
          const paper = toDecide.find(({ annotationKeys }) =>
            annotationKeys.includes(annotationKey),
          );
          if (!paper) return Effect.void;
          const { attachmentKey } = paper;
          return library.open({ attachmentKey, annotationKey });
        });
      const nextStep = (
        annotationKey: string,
        status: UnsentStatus,
      ): NoticeAction =>
        accessPrompt(status)
          ? {
              label: accessLabel(status),
              run: () => void run(allowEditing(annotationKey)),
            }
          : {
              label: m.notice_write_conflict_show(),
              run: () => void run(showAnnotation(annotationKey)),
            };
      const tellClosedEdit = Effect.fn("CapabilityNotices.tellClosedEdit")(
        function* (annotationKey: string, closed: ClosedEdit) {
          const news = closedEditNews(closed, now());
          closedWords.delete(annotationKey);
          if (news.kind === "screen-reader") {
            if (closed.kind === "waiting")
              closedWords.set(annotationKey, closed.text);
            return yield* Effect.sync(() => liveRegion.say(news.line));
          }
          if (ports.cardShown(annotationKey)) return;
          if (questionInPopup(annotationKey) === "shown") {
            yield* Effect.sleep(POPUP_CLOSES_WITHIN);
            if (questionInPopup(annotationKey) === "shown") return;
          }
          if (message) yield* message.notice.hide;
          const { title, reason, text, status } = news;
          const card = { text: null, comment: text, tags: [] };
          const words = copiedText([card]);
          const excerpt =
            words.length > SHOWN_TEXT_LENGTH
              ? `${words.slice(0, SHOWN_TEXT_LENGTH)}…`
              : words;
          const notice = yield* notifier.show(
            {
              title,
              lines: excerpt ? [reason, excerpt] : [reason],
              actions: [
                ...copyHelp([card]),
                ...(status ? [nextStep(annotationKey, status)] : []),
              ],
            },
            { duration: 0 },
          );
          message = { annotationKey, notice };
        },
      );
      const followClosedEdit = Effect.fnUntraced(function* (
        annotationKey: string,
      ) {
        const text = closedWords.get(annotationKey);
        const told = message?.annotationKey === annotationKey ? message : null;
        if (text === undefined && !told) return;
        const { unsent, textDrafts } =
          yield* repository.annotationState(annotationKey);
        if (!unsent) {
          if (textDrafts.comment || textDrafts.text) return;
          closedWords.delete(annotationKey);
          if (told) yield* told.notice.hide;
          if (message === told) message = null;
          return;
        }
        if (text === undefined || unsent.kind === "waiting") return;
        if (questionInPopup(annotationKey) === "after-comment") return;
        yield* tellClosedEdit(annotationKey, {
          kind: "waiting",
          text,
          status: unsent,
        });
      });
      yield* forkEach(repository.annotationChanged, (annotationKey) =>
        Effect.gen(function* () {
          const mutation = yield* repository.mutationFor(annotationKey);
          if (mutation.kind !== "conflict")
            ledger.conflictResolved(annotationKey);
          yield* followClosedEdit(annotationKey);
        }),
      );
      yield* forkEach(library.otherDataOpen, () =>
        show(otherDataNotice(now()), openEditingSettings),
      );
      yield* forkEach(library.editAccessRequests, ({ annotationKey }) => {
        run(allowEditing(annotationKey));
      });

      return CapabilityNotices.of({
        allowEditing,
        askOnlineAccess: askOnlineAccess(null),
        leaveQuestionsToPopup: Effect.fn(
          "CapabilityNotices.leaveQuestionsToPopup",
        )((inPopup) =>
          Effect.sync(() => {
            questionInPopup = inPopup;
          }),
        ),
        tellClosedEdit,
        showEditingCapability: Effect.fn(
          "CapabilityNotices.showEditingCapability",
        )((annotationKey) =>
          ports.online
            ? allowEditing(annotationKey)
            : Effect.andThen(repository.probe, openEditingSettings),
        ),
        reportBlockedGesture: Effect.fn(
          "CapabilityNotices.reportBlockedGesture",
        )(function* (attachmentKey) {
          const capability = yield* repository.capabilityFor(attachmentKey);
          yield* tellBlocked(attachmentKey, capability);
        }),
      });
    }).pipe(withLogCategory("annotation-repository")),
  );
}

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    CapabilityNotices: CapabilityNotices;
  }
}
