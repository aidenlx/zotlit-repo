import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import { Effect, Layer, Option, Stream } from "effect";

import { itemToTemplateBaseData } from "@zotlit/db/domain";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type { PaperToDecide } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { OnlineLibrary } from "./edit-access.ts";
import { groupOf, UnsentSender } from "./sender.ts";
import {
  needsDecision,
  refusalOf,
  UnsentAnnotations,
} from "./unsent-annotations.ts";

import { hasQuestion, nextStep } from "#core/unsent-annotation/model.ts";
import {
  asksOnline,
  onlineCapabilityOf,
} from "#obsidian/annotation-repository/capability.ts";
import { TargetOpener } from "#obsidian/attachment-open/open-target.ts";

const lacksOnlyPermission = (record: UnsentAnnotation) =>
  !hasQuestion(record) && refusalOf(record)?.kind === "no-write-access";

export const layerUnsentLibrary = ({
  access,
  accessChanges,
}: Pick<OnlineLibrary, "access" | "accessChanges">): Layer.Layer<
  UnsentLibrary,
  never,
  UnsentAnnotations | UnsentSender | ZoteroReads | TargetOpener
> =>
  Layer.effect(
    UnsentLibrary,
    Effect.gen(function* () {
      const unsent = yield* UnsentAnnotations;
      const { condition } = yield* UnsentSender;
      const { reads } = yield* ZoteroReads;
      const opener = yield* TargetOpener;

      const papersOf = Effect.fnUntraced(function* (
        records: readonly UnsentAnnotation[],
      ) {
        const first = new Map(
          records.toReversed().map((record) => [record.attachmentKey, record]),
        );
        if (first.size === 0) return [];
        const { attachments, parentItems } = yield* reads
          .AttachmentSources({
            attachmentKeys: [...first.keys()],
            username: null,
          })
          .pipe(
            Effect.orElseSucceed(() => ({ attachments: [], parentItems: [] })),
          );
        return Array.from(first, ([attachmentKey, { key }]): PaperToDecide => {
          const parentItemID = attachments.find(
            ({ indexedKey }) => indexedKey === attachmentKey,
          )?.parentItemID;
          const item = parentItems.find(
            ({ itemID }) => itemID === parentItemID,
          );
          return {
            title: item
              ? itemToTemplateBaseData({ item, tags: [] }).title
              : null,
            attachmentKey,
            annotationKey: key,
          };
        });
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
          open: ({ attachmentKey, annotationKey }) =>
            Effect.asVoid(
              opener.open(
                {
                  kind: "annotation",
                  attachmentKey,
                  annotationKey,
                  pageIndex: null,
                  pageLabel: null,
                },
                false,
              ),
            ),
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
