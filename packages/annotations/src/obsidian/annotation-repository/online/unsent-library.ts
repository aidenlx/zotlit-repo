import type { SenderState } from "#core/unsent-annotation/delivery.ts";
import type {
  Target,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";
import type { UnsentStatus } from "#obsidian/annotation-repository/core/model.ts";
import { Array as Arr, Effect, Equal, Layer, Option, Stream } from "effect";
import type { App } from "obsidian";

import { itemToTemplateBaseData } from "@zotlit/db/domain";
import { awaitConfirm } from "@zotlit/obsidian-kit/confirm.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  AnnotationToOpen,
  PaperToDecide,
} from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import { UnsentSender } from "./sender.ts";
import { tagsOf } from "./units.ts";
import { givenUp, UnsentAnnotations } from "./unsent-annotations.ts";

import {
  asksForAccess,
  statusOf,
  wordOf,
} from "#core/unsent-annotation/delivery.ts";
import { markOf } from "#core/unsent-annotation/mark.ts";
import { shownFields } from "#core/unsent-annotation/model.ts";
import {
  accessLabel,
  accessPrompt,
  refusalText,
  unsentTitle,
} from "#obsidian/annot-view/card-conflict.ts";
import { copyHelp } from "#obsidian/annot-view/card-verbs.ts";
import { copiedText } from "#obsidian/annot-view/copied-text.ts";
import { AnnotationViewReveal } from "#obsidian/annot-view/view-reveal.ts";
import { TargetOpener } from "#obsidian/attachment-open/open-target.ts";

export interface PresentZotero {
  readonly target: Effect.Effect<Target | null>;
  readonly targetChanges: Stream.Stream<unknown>;
  readonly hasLeftGroup: (groupID: number) => Effect.Effect<boolean>;
  readonly allowEditing: Effect.Effect<void>;
}

interface Unsent {
  readonly record: UnsentAnnotation;
  readonly status: UnsentStatus;
}

const unsentOf = (
  records: readonly UnsentAnnotation[],
  sender: SenderState,
): Unsent[] =>
  records.flatMap((record) => {
    const status = statusOf(record, wordOf(sender, record));
    return status ? [{ record, status }] : [];
  });

const needsUser = ({ status }: Unsent) => status.kind !== "waiting";

function reasonToDiscard({ record, status }: Unsent): string | null {
  if (status.kind === "waiting") return null;
  if (status.kind === "refused") return refusalText(status.refusal);
  return typeof record.target === "number"
    ? m.annot_view_unsent_reason_pdf_gone()
    : m.annot_view_unsent_reason_no_pdf();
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
    { text: markOf(fields).text || null, comment: null, tags: [] },
    { text: null, comment: fields.comment ?? null, tags: [] },
    { text: null, comment: null, tags: tagsOf(fields).map(({ name }) => name) },
  ];
};

export const layerUnsentLibrary = (
  zotero: PresentZotero,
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

      const papersOf = Effect.fnUntraced(function* (all: readonly Unsent[]) {
        if (all.length === 0) return [];
        const paperOf = yield* papersOn(
          Arr.dedupe(all.map(({ record }) => record.attachmentKey)),
        );
        const asks = ({ status }: Unsent) => asksForAccess(status);
        const listed = all
          .filter((of) => !asks(of) || paperOf(of.record.attachmentKey).gone)
          .toSorted((a, b) => Number(asks(a)) - Number(asks(b)))
          .map(({ record }) => record);
        const byPdf = Object.values(
          Arr.groupBy(listed, ({ attachmentKey }) => attachmentKey),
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
        function* ({ record, status }: Unsent, reason: string) {
          const words = wordsOf(record);
          let connects = false;
          const content = createFragment();
          content.createEl("p", { text: nameOf(record) });
          content.createEl("p", { text: reason });
          const discards = yield* awaitConfirm(
            {
              title: unsentTitle(status),
              content,
              action: m.annot_view_conflict_discard(),
              destructive: true,
              beside: [
                ...copyHelp(words),
                ...(asksForAccess(status)
                  ? [
                      {
                        label: accessLabel(status),
                        run: () => {
                          connects = true;
                        },
                        closes: true as const,
                      },
                    ]
                  : []),
              ],
            },
            app,
          );
          if (connects) yield* zotero.allowEditing;
          if (!discards) return false;
          const shown = fieldsOf(record);
          yield* unsent.change(
            { ...record, replicaVersion: Infinity },
            (held) =>
              held && Equal.equals(fieldsOf(held), shown)
                ? givenUp(held)
                : null,
          );
          return (yield* unsent.find(record.target, record.key)) !== null;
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
        const target = yield* zotero.target;
        const record =
          gone && target !== null
            ? yield* unsent.find(target, annotationKey)
            : null;
        const state = yield* sender.state;
        const [of] = unsentOf(record ? [record] : [], state);
        const groupID = parseIndexedKey(attachmentKey)?.groupID ?? null;
        const hasLeft =
          groupID !== null && (yield* zotero.hasLeftGroup(groupID));
        const reason =
          of &&
          (hasLeft
            ? m.annot_view_unsent_reason_left_group()
            : reasonToDiscard(of));
        if (reason) {
          const changed = yield* offerToDiscard(of, reason);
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
        const target = yield* zotero.target;
        yield* unsent.loaded;
        const records = yield* unsent.records;
        const own = records.filter((record) => record.target === target);
        const otherAccounts = records.length - own.length;
        const ownerUnknown = target === null && otherAccounts > 0;
        if (ownerUnknown) return null;
        const state = yield* sender.state;
        const all = unsentOf(own, state);
        const stuck = all.filter(needsUser);
        const notAllowed = Arr.countBy(stuck, ({ status }) =>
          asksForAccess(status),
        );
        return {
          target,
          summary: {
            waiting: all.length - stuck.length,
            notAllowed,
            decisions: stuck.length - notAllowed,
            otherAccounts,
          },
          stuck,
        };
      }).pipe(Effect.orElseSucceed(() => null));

      const summaries = Stream.mergeAll(
        [
          unsent.changes.pipe(
            Stream.filter(({ typing }) => !typing),
            Stream.map(() => undefined),
          ),
          Stream.map(sender.changes, () => undefined),
          Stream.map(zotero.targetChanges, () => undefined),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.mapEffect(() => present),
        // The sender changes at each key, and the papers need a read.
        Stream.changes,
        Stream.mapEffect(
          Effect.fnUntraced(function* (now) {
            return {
              source: "file" as const,
              elsewhere: [],
              summary: now && now.summary,
              access: Option.getOrNull(
                Arr.findFirst(now?.stuck ?? [], ({ status }) =>
                  Option.fromNullOr(accessPrompt(status)),
                ),
              ),
              toDecide: yield* papersOf(now?.stuck ?? []),
            };
          }),
        ),
      );

      return UnsentLibrary.of({
        changes: Stream.zipLatestWith(
          summaries,
          sender.condition,
          (now, condition) => ({ ...now, condition }),
        ),
        open,
        discard: Effect.fnUntraced(function* () {}),
        left: Effect.map(present, (now) => {
          if (!now) return null;
          const { target, summary } = now;
          if (typeof target !== "number")
            return { count: 0, remove: Effect.void };
          return {
            count: summary.waiting + summary.notAllowed + summary.decisions,
            remove: unsent.removeAll(target),
          };
        }),
      });
    }).pipe(withLogCategory("annotation-repository")),
  );
