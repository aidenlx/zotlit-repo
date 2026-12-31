import type { SenderState } from "#core/unsent-annotation/delivery.ts";
import type { Edit } from "#core/unsent-annotation/edits.ts";
import type {
  Target,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";
import type { UnsentStatus } from "#obsidian/annotation-repository/core/model.ts";
import {
  Array as Arr,
  Effect,
  Equal,
  Layer,
  Option,
  PubSub,
  Stream,
} from "effect";
import type { App } from "obsidian";

import { markupToPlainText } from "@zotlit/db/annotation-markup";
import { itemToTemplateBaseData } from "@zotlit/db/domain";
import { awaitConfirm } from "@zotlit/obsidian-kit/confirm.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import { annotationColorLabel } from "@zotlit/plugin-kernel/annotation-colors.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { LibrarySourceKind } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type {
  AnnotationAsking,
  AnnotationToOpen,
  PaperToDecide,
  SendCondition,
  UnsentElsewhere,
  UnsentSummary,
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
import { editsOf } from "#core/unsent-annotation/edits.ts";
import { markOf } from "#core/unsent-annotation/mark.ts";
import { shownFields } from "#core/unsent-annotation/model.ts";
import { isZoteroOrg } from "#core/unsent-annotation/stored-form.ts";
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

export type LocalZoteroState =
  | { readonly kind: "open"; readonly serverID: string }
  | { readonly kind: "closed" }
  | { readonly kind: "not-known" };

export interface PresentZotero {
  readonly source: LibrarySourceKind;
  readonly target: Effect.Effect<Option.Option<Target | null>>;
  readonly localZotero: Effect.Effect<LocalZoteroState>;
  readonly changes: Stream.Stream<unknown>;
  readonly hasLeftGroup: (groupID: number) => Effect.Effect<boolean>;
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

const NOT_KNOWN = {
  target: null,
  summary: null,
  elsewhere: [] as readonly UnsentElsewhere[],
  stuck: [] as readonly Unsent[],
};

const conditionBeside = (
  localZotero: LocalZoteroState,
  ofSender: SendCondition,
): SendCondition =>
  localZotero.kind === "closed" ? { kind: "offline" } : ofSender;

const countOf = ({ waiting, notAllowed, decisions }: UnsentSummary) =>
  waiting + notAllowed + decisions;

const needsUser = ({ status }: Unsent) => status.kind !== "waiting";

function reasonToDiscard({ record, status }: Unsent): string | null {
  if (status.kind === "waiting") return null;
  if (status.kind === "refused") return refusalText(status.refusal);
  return typeof record.target === "number"
    ? m.annot_view_unsent_reason_pdf_gone()
    : m.annot_view_unsent_reason_no_pdf();
}

const LABEL_LENGTH = 80;
const QUOTE_LENGTH = 60;

const shortened = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length).trimEnd()}…` : text;

function valueOf(edit: Edit): string {
  if ("names" in edit) return edit.names.join(", ");
  if (!("to" in edit)) return "";
  if (edit.to === null) return m.annot_view_conflict_no_value();
  return edit.kind === "color"
    ? annotationColorLabel(edit.to)
    : markupToPlainText(edit.to);
}

const editText = (edit: Edit) =>
  m.modal_unsent_discard_edit({
    kind: edit.kind,
    value: shortened(valueOf(edit), LABEL_LENGTH),
  });

/** The annotation of a delete that Zotero does not take is still there. */
const fieldsOf = (record: UnsentAnnotation) =>
  shownFields(record, { row: null, turnedDown: true });

const quoteOf = (record: UnsentAnnotation) =>
  markupToPlainText(markOf(fieldsOf(record) ?? {}).text);

const typeAndPageOf = (record: UnsentAnnotation) => {
  const { pageLabel } = markOf(fieldsOf(record) ?? {});
  return [
    m.workbench_annotation_type({ type: record.type }),
    ...(pageLabel ? [m.workbench_annotation_page({ page: pageLabel })] : []),
  ].join(" · ");
};

const nameOf = (record: UnsentAnnotation) =>
  copiedText(wordsOf(record)) || typeAndPageOf(record);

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
      const editAccessRequests = yield* PubSub.unbounded<AnnotationAsking>();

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
          if (connects)
            yield* PubSub.publish(editAccessRequests, {
              annotationKey: record.key,
            });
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
        const target = (yield* zotero.target).pipe(Option.getOrNull);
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

      const unsentByTarget = Effect.gen(function* () {
        yield* unsent.loaded;
        const records = yield* unsent.records;
        const state = yield* sender.state;
        return Map.groupBy(
          unsentOf(records, state),
          ({ record }) => record.target,
        );
      });

      const present = Effect.gen(function* () {
        const target = yield* zotero.target;
        const byTarget = yield* unsentByTarget;
        const mayBePresent = (of: Target) =>
          Option.match(target, {
            onNone: () => isZoteroOrg(of) === (zotero.source === "web-api"),
            onSome: (known) => of === known,
          });
        const all: Unsent[] = [];
        const elsewhere: UnsentElsewhere[] = [];
        for (const [of, ofTarget] of byTarget)
          if (mayBePresent(of)) all.push(...ofTarget);
          else elsewhere.push({ target: of, count: ofTarget.length });
        if (Option.isNone(target) && all.length > 0)
          return { ...NOT_KNOWN, elsewhere };
        const stuck = all.filter(needsUser);
        const notAllowed = Arr.countBy(stuck, ({ status }) =>
          asksForAccess(status),
        );
        return {
          target: Option.getOrNull(target),
          summary: {
            waiting: all.length - stuck.length,
            notAllowed,
            decisions: stuck.length - notAllowed,
          },
          elsewhere,
          stuck,
        };
      }).pipe(Effect.orElseSucceed(() => NOT_KNOWN));

      const discard = Effect.fn("UnsentLibrary.discard")(function* (
        target: Target,
      ) {
        const records = ((yield* unsentByTarget).get(target) ?? []).map(
          ({ record }) => record,
        );
        const content = createFragment();
        content.createEl("p", { text: m.modal_unsent_discard_content() });
        const names = content.createEl("ul");
        for (const record of records) {
          const line = names.createEl("li", {
            text: editsOf(record).map(editText).join(" · "),
          });
          line.createDiv({
            cls: cn("zt:text-muted-foreground"),
            text: shortened(
              quoteOf(record) || typeAndPageOf(record),
              QUOTE_LENGTH,
            ),
          });
        }
        const discards = yield* awaitConfirm(
          {
            title: m.modal_unsent_discard_title({ count: records.length }),
            content,
            action: m.annot_view_conflict_discard(),
            destructive: true,
            beside: copyHelp(records.flatMap(wordsOf)),
          },
          app,
        );
        if (discards) yield* unsent.removeAll(target);
      });

      const summaries = Stream.mergeAll(
        [
          unsent.changes.pipe(
            Stream.filter(({ typing }) => !typing),
            Stream.map(() => undefined),
          ),
          Stream.map(sender.changes, () => undefined),
          Stream.map(zotero.changes, () => undefined),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.mapEffect(() => Effect.zip(present, zotero.localZotero)),
        // The sender changes at each key, and the papers need a read.
        Stream.changes,
        Stream.mapEffect(
          Effect.fnUntraced(function* ([now, localZotero]) {
            const { summary, elsewhere, stuck } = now;
            return {
              localZotero,
              source: zotero.source,
              summary,
              elsewhere,
              access: Option.getOrNull(
                Arr.findFirst(stuck, ({ record, status }) =>
                  Option.map(
                    Option.fromNullOr(accessPrompt(status)),
                    (prompt) => ({ ...prompt, annotationKey: record.key }),
                  ),
                ),
              ),
              toDecide: yield* papersOf(stuck),
            };
          }),
        ),
      );

      const openData = Effect.gen(function* () {
        const localZotero = yield* zotero.localZotero;
        const { target, summary } = yield* present;
        if (localZotero.kind !== "open" || summary === null) return null;
        const { serverID } = localZotero;
        const isAwaitingOther = serverID !== target && countOf(summary) > 0;
        return { serverID, isAwaitingOther };
      });
      const otherDataOpen = Stream.merge(
        Stream.succeed(undefined),
        zotero.changes,
      ).pipe(
        Stream.mapEffect(() => openData),
        Stream.filter((open) => open !== null),
        Stream.changes,
        Stream.filter(({ isAwaitingOther }) => isAwaitingOther),
        Stream.map(() => undefined),
      );

      return UnsentLibrary.of({
        changes: Stream.zipLatestWith(
          summaries,
          sender.condition,
          ({ localZotero, ...now }, condition) => ({
            ...now,
            condition: conditionBeside(localZotero, condition),
          }),
        ),
        open,
        editAccessRequests: Stream.fromPubSub(editAccessRequests),
        otherDataOpen,
        discard,
        left: Effect.map(present, ({ target, summary }) => {
          if (summary === null) return null;
          if (typeof target !== "number")
            return { count: 0, remove: Effect.void };
          return {
            count: countOf(summary),
            remove: unsent.removeAll(target),
          };
        }),
      });
    }).pipe(withLogCategory("annotation-repository")),
  );
