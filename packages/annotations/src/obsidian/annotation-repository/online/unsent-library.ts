import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import { Array as Arr, Effect, Equal, Layer, Option, Stream } from "effect";
import type { App } from "obsidian";

import { itemToTemplateBaseData } from "@zotlit/db/domain";
import { awaitConfirm } from "@zotlit/obsidian-kit/confirm.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { EditAccess } from "@zotlit/plugin-services/obsidian/library-source/online-access.ts";
import type {
  AnnotationToOpen,
  PaperToDecide,
} from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { OnlineLibrary } from "./edit-access.ts";
import { groupOf, UnsentSender } from "./sender.ts";
import { markOf } from "./units.ts";
import {
  givenUp,
  needsDecision,
  refusalOf,
  UnsentAnnotations,
} from "./unsent-annotations.ts";

import {
  hasQuestion,
  nextStep,
  shownFields,
} from "#core/unsent-annotation/model.ts";
import { refusalText } from "#obsidian/annot-view/card-conflict.ts";
import { copyText } from "#obsidian/annot-view/card-verbs.ts";
import { copiedText } from "#obsidian/annot-view/copied-text.ts";
import { AnnotationViewReveal } from "#obsidian/annot-view/view-reveal.ts";
import {
  asksOnline,
  onlineCapabilityOf,
} from "#obsidian/annotation-repository/capability.ts";
import { TargetOpener } from "#obsidian/attachment-open/open-target.ts";

const lacksOnlyPermission = (record: UnsentAnnotation) =>
  !hasQuestion(record) && refusalOf(record)?.kind === "no-write-access";

function reasonToDiscard(
  record: UnsentAnnotation,
  now: EditAccess,
): string | null {
  const groupID = groupOf(record);
  if (groupID !== null && now.kind === "known" && !now.access.groups[groupID])
    return m.annot_view_unsent_reason_left_group();
  const refusal = refusalOf(record);
  return refusal?.kind === "pdf-not-in-zotero" ? refusalText(refusal) : null;
}

const LABEL_LENGTH = 80;

const nameOf = (record: UnsentAnnotation) => {
  const { pageLabel } = markOf(shownFields(record, null) ?? {});
  return (
    copiedText(wordsOf(record)) ||
    [
      m.workbench_annotation_type({ type: record.type }),
      ...(pageLabel ? [m.workbench_annotation_page({ page: pageLabel })] : []),
    ].join(" · ")
  );
};

const wordsOf = (record: UnsentAnnotation) => {
  const fields = shownFields(record, null) ?? {};
  return [
    { text: markOf(fields).text || null, comment: null },
    { text: null, comment: fields.comment ?? null },
  ];
};

export const layerUnsentLibrary = (
  { access, accessChanges }: Pick<OnlineLibrary, "access" | "accessChanges">,
  app: App,
): Layer.Layer<
  UnsentLibrary,
  never,
  | UnsentAnnotations
  | UnsentSender
  | ZoteroReads
  | TargetOpener
  | AnnotationViewReveal
> =>
  Layer.effect(
    UnsentLibrary,
    Effect.gen(function* () {
      const unsent = yield* UnsentAnnotations;
      const { condition } = yield* UnsentSender;
      const { reads } = yield* ZoteroReads;
      const opener = yield* TargetOpener;
      const { revealAnnotation } = yield* AnnotationViewReveal;

      const papersOn = (attachmentKeys: readonly string[]) =>
        reads.AttachmentSources({ attachmentKeys, username: null }).pipe(
          Effect.orElseSucceed(() => null),
          Effect.map((sources) => (attachmentKey: string) => {
            const attachment = sources?.attachments.find(
              ({ indexedKey }) => indexedKey === attachmentKey,
            );
            return {
              gone: sources !== null && !attachment,
              item: sources?.parentItems.find(
                ({ itemID }) => itemID === attachment?.parentItemID,
              ),
            };
          }),
        );

      const papersOf = Effect.fnUntraced(function* (
        records: readonly UnsentAnnotation[],
      ) {
        const byPdf = Object.values(
          Arr.groupBy(records, ({ attachmentKey }) => attachmentKey),
        );
        if (byPdf.length === 0) return [];
        const paperOf = yield* papersOn(
          byPdf.map(([{ attachmentKey }]) => attachmentKey),
        );
        return byPdf.flatMap((onPdf): PaperToDecide[] => {
          const [{ attachmentKey }] = onPdf;
          const { item } = paperOf(attachmentKey);
          const title =
            item && itemToTemplateBaseData({ item, tags: [] }).title;
          if (title)
            return [
              {
                label: title,
                attachmentKey,
                annotationKeys: Arr.map(onPdf, ({ key }) => key),
              },
            ];
          return onPdf.map((record) => ({
            label: nameOf(record).slice(0, LABEL_LENGTH),
            attachmentKey,
            annotationKeys: [record.key],
          }));
        });
      });

      /** Gives `true` when the annotation changed during the question. */
      const offerToDiscard = Effect.fnUntraced(
        function* (record: UnsentAnnotation, reason: string) {
          const words = wordsOf(record);
          const content = createFragment();
          content.createEl("p", { text: nameOf(record) });
          content.createEl("p", { text: reason });
          const discards = yield* awaitConfirm(
            {
              title:
                record.wish.kind === "delete"
                  ? m.annot_view_unsent_refused_delete_title()
                  : m.annot_view_unsent_refused_title(),
              content,
              action: m.annot_view_conflict_discard(),
              destructive: true,
              ...(copiedText(words) !== "" && {
                beside: {
                  label: m.annot_view_unsent_copy_text(),
                  run: () => copyText(words),
                },
              }),
            },
            app,
          );
          if (!discards) return false;
          const shown = shownFields(record, null);
          let changed = false;
          yield* unsent.change(
            { ...record, replicaVersion: Infinity },
            (held) => {
              if (!held) return null;
              changed = !Equal.equals(shownFields(held, null), shown);
              return changed ? null : givenUp(held);
            },
          );
          return changed;
        },
        Effect.catchCause((cause) =>
          Effect.as(
            Effect.logError("An unsent annotation was not discarded", cause),
            false,
          ),
        ),
      );

      const open = Effect.fnUntraced(function* ({
        attachmentKey,
        annotationKey,
      }: AnnotationToOpen): Effect.fn.Return<void> {
        const paperOf = yield* papersOn([attachmentKey]);
        const { gone, item } = paperOf(attachmentKey);
        const now = yield* access;
        const record =
          gone && now.kind === "known"
            ? yield* unsent.find(now.access.userID, annotationKey)
            : null;
        const reason = record && reasonToDiscard(record, now);
        if (reason) {
          const changed = yield* offerToDiscard(record, reason);
          if (changed) yield* open({ attachmentKey, annotationKey });
          return;
        }
        if (item && revealAnnotation) {
          revealAnnotation(annotationKey, {
            itemKey: item.indexedKey,
            attachmentKey,
          });
          return;
        }
        yield* opener.open(
          {
            kind: "annotation",
            attachmentKey,
            annotationKey,
            pageIndex: null,
            pageLabel: null,
          },
          false,
        );
      });

      const present = Effect.gen(function* () {
        const now = yield* access;
        const userID = now.kind === "known" ? now.access.userID : null;
        const all = yield* unsent.summary(userID);
        const ownerUnknown = userID === null && all.otherAccounts > 0;
        if (ownerUnknown) return null;
        const own = (yield* unsent.records).filter(
          (record) => record.userID === userID,
        );
        const blocked = own.filter(
          (record) =>
            nextStep(record) !== null &&
            asksOnline(onlineCapabilityOf(now, groupOf(record))),
        ).length;
        const withoutPermission = own.filter(lacksOnlyPermission).length;
        return {
          userID,
          summary: {
            ...all,
            waiting: all.waiting - blocked,
            refused: all.refused - withoutPermission,
            notAllowed: blocked + withoutPermission,
          },
          toDecide: yield* papersOf(
            own.filter(
              (record) => needsDecision(record) && !lacksOnlyPermission(record),
            ),
          ),
        };
      }).pipe(Effect.orElseSucceed(() => null));

      const summaries = Stream.mergeAll(
        [
          Stream.make(undefined),
          unsent.changes.pipe(
            Stream.filter(({ typing }) => !typing),
            Stream.map(() => undefined),
          ),
          Stream.map(accessChanges, () => undefined),
        ],
        { concurrency: "unbounded" },
      ).pipe(Stream.mapEffect(() => present));

      return UnsentLibrary.of(
        Option.some({
          changes: Stream.zipLatestWith(
            summaries,
            condition,
            (now, sending) => ({
              summary: now && now.summary,
              toDecide: now?.toDecide ?? [],
              condition: sending,
            }),
          ),
          open,
          left: Effect.map(present, (now) => {
            if (!now) return null;
            const { userID, summary } = now;
            return {
              count:
                summary.waiting +
                summary.notAllowed +
                summary.refused +
                summary.questions,
              remove: userID === null ? Effect.void : unsent.removeAll(userID),
            };
          }),
        }),
      );
    }).pipe(withLogCategory("annotation-repository")),
  );
