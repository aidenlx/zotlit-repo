import type {
  Refusal,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";
import { Effect, Layer, Option, Stream } from "effect";
import type { App } from "obsidian";

import { itemToTemplateBaseData } from "@zotlit/db/domain";
import { awaitConfirm } from "@zotlit/obsidian-kit/confirm.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PaperToDecide } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { OnlineLibrary } from "./edit-access.ts";
import { groupOf, UnsentSender } from "./sender.ts";
import { markOf } from "./units.ts";
import {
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

const LABEL_LENGTH = 80;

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
        const first = new Map(
          records.toReversed().map((record) => [record.attachmentKey, record]),
        );
        if (first.size === 0) return [];
        const paperOf = yield* papersOn([...first.keys()]);
        return Array.from(first, ([attachmentKey, record]): PaperToDecide => {
          const { item } = paperOf(attachmentKey);
          return {
            label: item
              ? itemToTemplateBaseData({ item, tags: [] }).title
              : copiedText(wordsOf(record)).slice(0, LABEL_LENGTH) || null,
            attachmentKey,
            annotationKey: record.key,
          };
        });
      });

      const offerToDiscard = Effect.fnUntraced(
        function* (record: UnsentAnnotation, refusal: Refusal) {
          const words = wordsOf(record);
          const discards = yield* awaitConfirm(
            {
              title: m.annot_view_unsent_refused_title(),
              content: refusalText(refusal),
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
          if (!discards) return;
          yield* unsent.change(
            { ...record, replicaVersion: Infinity },
            (held) => held && { ...held, wish: { kind: "absent" } },
          );
        },
        Effect.catchCause((cause) =>
          Effect.logError("An unsent annotation was not discarded", cause),
        ),
      );

      const open = Effect.fnUntraced(function* ({
        attachmentKey,
        annotationKey,
      }: PaperToDecide) {
        const paperOf = yield* papersOn([attachmentKey]);
        const { gone, item } = paperOf(attachmentKey);
        const now = yield* access;
        const record =
          gone && now.kind === "known"
            ? yield* unsent.find(now.access.userID, annotationKey)
            : null;
        const refusal = record && refusalOf(record);
        if (refusal) return yield* offerToDiscard(record, refusal);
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
          Stream.map(unsent.changes, () => undefined),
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
