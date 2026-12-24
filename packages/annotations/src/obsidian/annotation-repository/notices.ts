import {
  Clock,
  Context,
  Duration,
  Effect,
  FiberSet,
  Layer,
  Option,
  Stream,
} from "effect";

import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";
import type { NoticeHandle } from "@zotlit/obsidian-kit/notifier.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import { dateTimeClock } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import type { LibrarySourceView } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import type { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type { UnsentLibraryState } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";

import type { CapabilityNotice } from "./capability-notices.ts";
import {
  allowEditingNotice,
  blockedNotice,
  CapabilityNoticeLedger,
  decisionNotice,
  onlineAccessNotice,
} from "./capability-notices.ts";
import type { EditingCapability } from "./capability.ts";
import { asksOnline } from "./capability.ts";
import { AnnotationRepository } from "./service.ts";

import { needsPermission } from "#obsidian/annot-view/card-conflict.ts";

const NOTICE_DURATION = Duration.seconds(10);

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

export function noticeDuration({
  sticky,
  durationMs,
}: CapabilityNotice): number {
  if (sticky) return 0;
  return durationMs ?? Duration.toMillis(NOTICE_DURATION);
}

export type PopupQuestion = "shown" | "after-comment" | null;

const NO_PERMISSION: EditingCapability = {
  kind: "authorization-required",
  online: true,
};

export class CapabilityNotices extends Context.Service<
  CapabilityNotices,
  {
    readonly allowEditing: Effect.Effect<void>;
    readonly askOnlineAccess: Effect.Effect<void, Error>;
    readonly showEditingCapability: Effect.Effect<void>;
    readonly leaveQuestionsToPopup: (
      questionInPopup: (annotationKey: string) => PopupQuestion,
    ) => Effect.Effect<void>;
    reportBlockedGesture(attachmentKey: string): Effect.Effect<void>;
  }
>()("zotlit/annotation-repository/CapabilityNotices") {}

export interface CapabilityNoticePorts {
  readonly openEditingSettings: () => void;
  readonly cardShown: (annotationKey: string) => boolean;
  readonly revealAnnotation: ((annotationKey: string) => void) | null;
  readonly online:
    | (Pick<LibrarySource["Service"], "askAccess" | "followAccess"> & {
        readonly view: Effect.Effect<Pick<LibrarySourceView, "status">>;
      })
    | null;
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
          { duration: noticeDuration(notice) },
        );
      });
      let question: NoticeHandle | null = null;
      let questionInPopup = (_annotationKey: string): PopupQuestion => null;
      const openEditingSettings = Effect.sync(() =>
        ports.openEditingSettings(),
      );
      const showProblem = (notice: CapabilityNotice | null) =>
        notice ? show(notice, openEditingSettings) : Effect.void;

      const authorizeLocally: Effect.Effect<void> = Effect.gen(function* () {
        const authorizeResult = yield* api.authorize;
        const notice = allowEditingNotice(authorizeResult);
        if (notice) yield* show(notice, allowEditing);
      });
      const askOnlineAccess = Effect.suspend(
        () =>
          ports.online?.askAccess((access) =>
            show(onlineAccessNotice(access), allowEditing),
          ) ?? Effect.void,
      ).pipe(Effect.withSpan("CapabilityNotices.askOnlineAccess"));
      const allowOnline = ({ view }: NonNullable<typeof ports.online>) =>
        Effect.gen(function* () {
          const { status } = yield* view;
          if (status.kind !== "running" || !status.fromAccount)
            return yield* openEditingSettings;
          yield* askOnlineAccess.pipe(
            Effect.catch((error) =>
              Effect.andThen(
                Effect.logWarning("The account page did not open", error),
                openEditingSettings,
              ),
            ),
          );
        });
      const allowEditing: Effect.Effect<void> = Effect.suspend(() =>
        ports.online ? allowOnline(ports.online) : authorizeLocally,
      ).pipe(Effect.withSpan("CapabilityNotices.allowEditing"));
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
        if (!asksOnline(capability))
          return yield* Effect.asVoid(show(notice, openEditingSettings));
        yield* askPermission(notice);
      });
      const askPermission = Effect.fnUntraced(function* (
        notice: CapabilityNotice,
      ) {
        if (question) yield* question.hide;
        question = yield* show(notice, allowEditing);
      });
      const reveal = (annotationKey: string) =>
        Effect.sync(() => ports.revealAnnotation?.(annotationKey));
      const unsentLibrary = yield* UnsentLibrary;
      const library = Option.getOrNull(unsentLibrary);
      const known = (library?.changes ?? Stream.empty).pipe(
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
        if (!library || !summary || !paper) return Effect.void;
        return show(
          decisionNotice({
            count: summary.questions + summary.refused,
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
        state.toDecide.length === 0 && (state.summary?.notAllowed ?? 0) > 0
          ? askPermission(blockedNotice(NO_PERMISSION, now()))
          : tellDecisions(state),
      );
      yield* forkEach(repository.writeConflicts, (conflict) =>
        Effect.gen(function* () {
          const { annotationKey } = conflict;
          if (ports.cardShown(annotationKey)) return;
          if (ports.online) {
            const inPopup = questionInPopup(annotationKey);
            if (inPopup === "shown") return;
            const { unsent } = yield* repository.annotationState(annotationKey);
            if (needsPermission(unsent)) {
              if (inPopup === null)
                yield* tellBlocked(conflict.attachmentKey, NO_PERMISSION);
              return;
            }
          }
          const notice = ledger.conflictOffScreen(annotationKey);
          if (!notice) return;
          yield* Effect.logDebug(
            "A write conflict stands on a card no view shows",
          ).pipe(Effect.annotateLogs({ annotationKey }));
          if (library)
            yield* Stream.runForEach(known, (state) =>
              tellDecisions(state, conflict),
            );
          else yield* show(notice, reveal(annotationKey));
        }),
      );
      yield* forkEach(repository.annotationChanged, (annotationKey) =>
        Effect.gen(function* () {
          const mutation = yield* repository.mutationFor(annotationKey);
          if (mutation.kind !== "conflict")
            ledger.conflictResolved(annotationKey);
        }),
      );
      yield* forkEach(api.writeRefusals, ({ failure, library }) =>
        showProblem(ledger.writeRefused(failure, library)),
      );
      yield* forkEach(api.serverChanges, (serverID) =>
        showProblem(ledger.serverChanged(serverID)),
      );
      yield* forkEach(api.writeRefusalsRetired, () => {
        ledger.writeRefusalsRetired();
      });

      return CapabilityNotices.of({
        allowEditing,
        askOnlineAccess,
        leaveQuestionsToPopup: Effect.fn(
          "CapabilityNotices.leaveQuestionsToPopup",
        )((inPopup) =>
          Effect.sync(() => {
            questionInPopup = inPopup;
          }),
        ),
        showEditingCapability: (ports.online
          ? allowEditing
          : Effect.andThen(repository.probe, openEditingSettings)
        ).pipe(Effect.withSpan("CapabilityNotices.showEditingCapability")),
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
