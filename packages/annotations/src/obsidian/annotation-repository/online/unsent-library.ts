import type {
  LibraryWord,
  SenderState,
} from "#core/unsent-annotation/delivery.ts";
import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import type { UnsentStatus } from "#obsidian/annotation-repository/core/model.ts";
import { Array as Arr, Effect, Equal, Layer, Option, Stream } from "effect";
import type { App } from "obsidian";

import { itemToTemplateBaseData } from "@zotlit/db/domain";
import { awaitConfirm } from "@zotlit/obsidian-kit/confirm.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { EditAccess } from "@zotlit/plugin-services/core/library-source/access.ts";
import type {
  AnnotationToOpen,
  PaperToDecide,
} from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { OnlineLibrary } from "./edit-access.ts";
import { UnsentSender } from "./sender.ts";
import { markOf } from "./units.ts";
import { givenUp, UnsentAnnotations } from "./unsent-annotations.ts";

import { statusOf, wordOf } from "#core/unsent-annotation/delivery.ts";
import { shownFields } from "#core/unsent-annotation/model.ts";
import { refusalText } from "#obsidian/annot-view/card-conflict.ts";
import { copyText } from "#obsidian/annot-view/card-verbs.ts";
import { copiedText } from "#obsidian/annot-view/copied-text.ts";
import { AnnotationViewReveal } from "#obsidian/annot-view/view-reveal.ts";
import { TargetOpener } from "#obsidian/attachment-open/open-target.ts";

interface Waiting {
  readonly record: UnsentAnnotation;
  readonly status: UnsentStatus;
  readonly word: LibraryWord;
}

const waitingOf = (
  records: readonly UnsentAnnotation[],
  sender: SenderState,
): Waiting[] =>
  records.flatMap((record) => {
    const word = wordOf(sender, record);
    const status = statusOf(record, word);
    return status ? [{ record, status, word }] : [];
  });

type Place = "waiting" | "notAllowed" | "refused" | "questions";

function placeOf({ status, word }: Waiting): Place {
  switch (status.kind) {
    case "waiting":
      return word === "key-problem" ? "notAllowed" : "waiting";
    case "refused":
      return status.refusal.kind === "no-write-access"
        ? "notAllowed"
        : "refused";
    default:
      return "questions";
  }
}

function reasonToDiscard(
  { record, status }: Waiting,
  now: EditAccess,
): string | null {
  const groupID = parseIndexedKey(record.attachmentKey)?.groupID ?? null;
  if (groupID !== null && now.kind === "known" && !now.access.groups[groupID])
    return m.annot_view_unsent_reason_left_group();
  return status.kind === "refused" &&
    status.refusal.kind === "pdf-not-in-zotero"
    ? refusalText(status.refusal)
    : null;
}

const LABEL_LENGTH = 80;

/** The annotation of a delete that Zotero does not take is still there. */
const fieldsOf = (record: UnsentAnnotation) =>
  shownFields(record, { row: null, turnedDown: true });

const nameOf = (record: UnsentAnnotation) => {
  const { pageLabel } = markOf(fieldsOf(record) ?? {});
  return (
    copiedText(wordsOf(record)) ||
    [
      m.workbench_annotation_type({ type: record.type }),
      ...(pageLabel ? [m.workbench_annotation_page({ page: pageLabel })] : []),
    ].join(" · ")
  );
};

const wordsOf = (record: UnsentAnnotation) => {
  const fields = fieldsOf(record) ?? {};
  return [
    { text: markOf(fields).text || null, comment: null },
    { text: null, comment: fields.comment ?? null },
  ];
};

export const layerUnsentLibrary = (
  { access }: Pick<OnlineLibrary, "access">,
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
      const sender = yield* UnsentSender;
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

      const offerToDiscard = Effect.fnUntraced(
        function* ({ record, status }: Waiting, reason: string) {
          const words = wordsOf(record);
          const content = createFragment();
          content.createEl("p", { text: nameOf(record) });
          content.createEl("p", { text: reason });
          const title =
            record.wish.kind === "delete"
              ? m.annot_view_unsent_refused_delete_title()
              : m.annot_view_unsent_refused_title();
          const discards = yield* awaitConfirm(
            {
              title: status.mayHaveArrived
                ? m.annot_view_unsent_unknown()
                : title,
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
          const shown = fieldsOf(record);
          yield* unsent.change(
            { ...record, replicaVersion: Infinity },
            (held) =>
              held && Equal.equals(fieldsOf(held), shown)
                ? givenUp(held)
                : null,
          );
          return (yield* unsent.find(record.userID, record.key)) !== null;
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
        const state = yield* sender.state;
        const [waiting] = waitingOf(record ? [record] : [], state);
        const reason = waiting && reasonToDiscard(waiting, now);
        if (reason) {
          const changed = yield* offerToDiscard(waiting, reason);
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
        yield* unsent.loaded;
        const records = yield* unsent.records;
        const own = records.filter((record) => record.userID === userID);
        const otherAccounts = records.length - own.length;
        const ownerUnknown = userID === null && otherAccounts > 0;
        if (ownerUnknown) return null;
        const state = yield* sender.state;
        const all = waitingOf(own, state);
        const count = (place: Place) =>
          all.filter((waiting) => placeOf(waiting) === place).length;
        return {
          userID,
          summary: {
            waiting: count("waiting"),
            notAllowed: count("notAllowed"),
            refused: count("refused"),
            questions: count("questions"),
            otherAccounts,
          },
          toDecide: all.flatMap((waiting) =>
            ["refused", "questions"].includes(placeOf(waiting))
              ? [waiting.record]
              : [],
          ),
        };
      }).pipe(Effect.orElseSucceed(() => null));

      const summaries = Stream.mergeAll(
        [
          unsent.changes.pipe(
            Stream.filter(({ typing }) => !typing),
            Stream.map(() => undefined),
          ),
          Stream.map(sender.changes, () => undefined),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.mapEffect(() => present),
        // The sender changes at each key, and the papers need a read.
        Stream.changes,
        Stream.mapEffect(
          Effect.fnUntraced(function* (now) {
            return {
              summary: now && now.summary,
              toDecide: yield* papersOf(now?.toDecide ?? []),
            };
          }),
        ),
      );

      return UnsentLibrary.of(
        Option.some({
          changes: Stream.zipLatestWith(
            summaries,
            sender.condition,
            (now, condition) => ({ ...now, condition }),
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
