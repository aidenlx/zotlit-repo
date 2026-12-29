import type {
  AnnotationCitation,
  AnnotationInsertRequest,
} from "#obsidian/annot-view/note-actions.ts";
import type { LoadTarget } from "#obsidian/annot-view/resolve-target.ts";
import type { FollowMode } from "#obsidian/annot-view/state.ts";
import type {
  AnnotationRecord,
  HistoryDirection,
  MutationState,
  TextField,
} from "#obsidian/annotation-repository/service.ts";
import type { ExcerptRequest } from "#obsidian/excerpt-image/service.ts";
import { Cause, Effect, Option } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { isChildItemFields } from "@zotlit/db/domain";
import { viewRuntime } from "@zotlit/obsidian-kit/view-atoms.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { itemSummary } from "@zotlit/plugin-kernel/item-summary.ts";
import type {} from "@zotlit/plugin-services/core/local-server/settings.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { libraryTagNames } from "@zotlit/plugin-services/obsidian/database/library-tag-names.ts";
import { readerTargetAtom } from "@zotlit/plugin-services/obsidian/local-server/atoms.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { zoteroDataDirAtom } from "@zotlit/plugin-services/obsidian/zotero-pref/atoms.ts";
import { zoteroRevisionAtom } from "@zotlit/zotero-reads/client/atoms.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { ExcerptImageTarget } from "./excerpt-image-state.ts";

import { AnnotationNoteActions } from "#obsidian/annot-view/note-actions.ts";
import {
  annotationChangeAtom,
  annotationListsChangeAtom,
} from "#obsidian/annotation-repository/atoms.ts";
import { CapabilityNotices } from "#obsidian/annotation-repository/notices.ts";
import { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";
import { ExcerptDisplays } from "#obsidian/excerpt-image/display.ts";
import { savedExcerptRequestFor } from "#obsidian/excerpt-image/request.ts";

export const resultValue = <A, E>(
  result: AsyncResult.AsyncResult<A, E>,
): A | null =>
  AsyncResult.isFailure(result)
    ? null
    : Option.getOrNull(AsyncResult.value(result));

export const requireResult = <A, E>(result: AsyncResult.AsyncResult<A, E>): A =>
  AsyncResult.getOrThrow(result);

const changedKey = <A>(
  source: Atom.Atom<ReadonlyMap<string, A>>,
  key: string,
) => Atom.map(source, (changes) => changes.get(key) ?? null);

export const heldListAtom = Atom.family((key: string) => {
  const changed = changedKey(annotationListsChangeAtom, key);
  return viewRuntime.atom((get) => {
    get(changed);
    return Effect.flatMap(AnnotationRepository, (repository) =>
      repository.peek(key),
    );
  });
});

export const annotationStateAtom = Atom.family((key: string) => {
  const changed = changedKey(annotationChangeAtom, key);
  return viewRuntime.atom((get) => {
    get(changed);
    return Effect.flatMap(AnnotationRepository, (repository) =>
      repository.annotationState(key),
    );
  });
});

export const makeAttachmentRead = (key: string) => {
  const changed = changedKey(annotationListsChangeAtom, key);
  return viewRuntime.atom((get) => {
    get(changed);
    get(zoteroDataDirAtom);
    return Effect.gen(function* () {
      const scope = (yield* (yield* ZoteroPref).current).dataDir;
      const list = yield* (yield* AnnotationRepository).read(key);
      return { list, scope };
    });
  });
};

export const makeHoldAttachmentsCommand = () =>
  viewRuntime.fn((keys: readonly string[]) =>
    Effect.flatMap(AnnotationRepository, (repository) => repository.hold(keys)),
  );

export const makeTargetRead = (target: LoadTarget, mode: FollowMode) =>
  viewRuntime.atom(
    Effect.gen(function* () {
      const { reads } = yield* ZoteroReads;
      const [attachments, items] = yield* Effect.all(
        [
          reads.AnnotViewAttachments({
            libraryID: target.libraryID,
            key: target.key,
            standalone: target.itemKey === null,
          }),
          mode === "active-tab" || target.itemKey === null
            ? Effect.succeed(null)
            : reads
                .ItemsByIndexedKeys({ indexedKeys: [target.itemKey] })
                .pipe(Effect.orElseSucceed(() => null)),
        ],
        { concurrency: "unbounded" },
      );
      const item =
        target.itemKey === null ? undefined : items?.get(target.itemKey);
      return {
        attachments,
        itemDisplay:
          item && !isChildItemFields(item.fields)
            ? itemSummary(item, item.fields)
            : null,
      };
    }),
  );

type DraftRequest =
  | { kind: "edit-field"; key: string; field: TextField; text?: string }
  | { kind: "edit-tags"; key: string; names?: readonly string[] }
  | { kind: "type-tag"; key: string; text: string }
  | { kind: "discard-field"; key: string; field: TextField }
  | { kind: "discard-tags"; key: string }
  | { kind: "close-tags"; key: string }
  | { kind: "discard-conflict"; key: string; asShown: AnnotationRecord };

export const annotationDraftCommand = viewRuntime.fn((request: DraftRequest) =>
  Effect.gen(function* () {
    const repository = yield* AnnotationRepository;
    switch (request.kind) {
      case "edit-field":
        return (
          (yield* request.text === undefined
            ? repository.editTextField(request.field, request.key)
            : repository.editTextField(
                request.field,
                request.key,
                request.text,
              )) !== null
        );
      case "edit-tags":
        return (
          (yield* request.names === undefined
            ? repository.editTags(request.key)
            : repository.editTags(request.key, request.names)) !== null
        );
      case "type-tag":
        yield* repository.typeTag(request.key, request.text);
        return false;
      case "discard-field":
        yield* repository.discardTextDraft(request.field, request.key);
        return false;
      case "discard-tags":
        yield* repository.discardTagDraft(request.key);
        return false;
      case "close-tags":
        yield* repository.closeTagEditor(request.key);
        return false;
      case "discard-conflict":
        yield* repository.discardConflict(request.key, request.asShown);
        return false;
    }
  }),
);

export type AnnotationWriteRequest =
  | {
      kind: "submit-field";
      key: string;
      field: TextField;
      automatic?: boolean;
      text?: string;
    }
  | { kind: "close-field"; key: string; field: TextField }
  | { kind: "submit-tags"; key: string; automatic?: boolean }
  | { kind: "retry"; key: string; field?: TextField }
  | { kind: "keep-both"; key: string }
  | { kind: "color"; keys: readonly string[]; color: string }
  | { kind: "delete"; keys: readonly string[] };

export const annotationWriteCommand = Atom.keepAlive(
  viewRuntime.fn(
    (
      request: AnnotationWriteRequest & {
        complete: (states: readonly MutationState[]) => void;
      },
    ) =>
      Effect.gen(function* () {
        const repository = yield* AnnotationRepository;
        switch (request.kind) {
          case "submit-field":
            if (request.text !== undefined)
              yield* repository.editTextField(
                request.field,
                request.key,
                request.text,
              );
            return [
              yield* repository.submitTextField(request.field, request.key, {
                automatic: request.automatic,
              }),
            ];
          case "close-field": {
            const { field, key } = request;
            const closed = yield* repository.closeEditor(field, key);
            yield* (yield* CapabilityNotices).tellClosedEdit(key, closed);
            return [];
          }
          case "submit-tags":
            return [
              yield* repository.submitTags(request.key, {
                automatic: request.automatic,
              }),
            ];
          case "retry":
            return [
              yield* request.field
                ? repository.retryTextDraft(request.field, request.key)
                : repository.retryWrite(request.key),
            ];
          case "keep-both":
            return [yield* repository.keepBothComments(request.key)];
          case "color": {
            const [key] = request.keys;
            if (!key) return [];
            return request.keys.length === 1
              ? [yield* repository.patchColor(key, request.color)]
              : yield* repository.patchColors(request.keys, request.color);
          }
          case "delete": {
            const [key] = request.keys;
            if (!key) return [];
            return request.keys.length === 1
              ? [yield* repository.deleteAnnotation(key)]
              : yield* repository.deleteAnnotations(request.keys);
          }
        }
      }).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning(
              "Annotation write failed",
              Cause.squash(cause),
            ).pipe(
              Effect.as<readonly MutationState[]>([
                { kind: "failed", failure: { kind: "unknown-outcome" } },
              ]),
            ),
        ),
        Effect.tap((states) => Effect.sync(() => request.complete(states))),
        withLogCategory("annot-view"),
      ),
    { concurrent: true },
  ),
);

export const makeExcerptRequestCommand = () =>
  viewRuntime.fn(
    (
      request: Pick<
        ExcerptImageTarget,
        "annotation" | "source" | "sourceScope"
      > & {
        complete: (value: ExcerptRequest | null) => void;
      },
    ) =>
      Effect.gen(function* () {
        const pref = yield* ZoteroPref;
        if ((yield* pref.current).dataDir !== request.sourceScope) return null;
        return yield* savedExcerptRequestFor(request);
      }).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() =>
            request.complete(exit._tag === "Success" ? exit.value : null),
          ),
        ),
      ),
    { concurrent: true },
  );

export const makeRefreshCommand = () =>
  viewRuntime.fn((request: { keys: readonly string[]; complete: () => void }) =>
    Effect.gen(function* () {
      const repository = yield* AnnotationRepository;
      yield* Effect.forEach(request.keys, (key) => repository.refresh(key), {
        concurrency: "unbounded",
      });
    }).pipe(Effect.onExit(() => Effect.sync(request.complete))),
  );

export const annotationHistoryCommand = Atom.keepAlive(
  viewRuntime.fn(
    (request: {
      key: string;
      direction: HistoryDirection;
      complete: (
        outcome: import("#obsidian/annotation-repository/service.ts").HistoryOutcome,
      ) => void;
    }) =>
      Effect.gen(function* () {
        const repository = yield* AnnotationRepository;
        const outcome = yield* request.direction === "undo"
          ? repository.undo(request.key)
          : repository.redo(request.key);
        yield* Effect.sync(() => request.complete(outcome));
      }),
    { concurrent: true },
  ),
);

export const enableLiveUpdatesCommand = viewRuntime.fn(() =>
  Effect.flatMap(PluginSettings, (settings) =>
    settings.update({ "server.enabled": true, "server.live-update": true }),
  ),
);

export const readerResolutionAtom = viewRuntime.atom((get) => {
  const pushed = get(readerTargetAtom);
  get(zoteroRevisionAtom);
  return Effect.gen(function* () {
    if (!pushed) return null;
    const named = yield* (yield* ZoteroReads).reads.ReaderTargetKeys({
      attachmentID: pushed.attachmentID,
      selected: pushed.selected,
    });
    return named
      ? {
          target: {
            attachmentKey: named.attachmentKey,
            itemKey: named.itemKey,
          },
          selected: named.selected,
        }
      : null;
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not name the Zotero reader target", error).pipe(
        Effect.as(null),
      ),
    ),
    withLogCategory("annot-view"),
  );
});

export const editingCapabilityCommand = viewRuntime.fn(
  (request: { kind: "allow" } | { kind: "blocked"; key: string }) =>
    Effect.gen(function* () {
      const notices = yield* CapabilityNotices;
      yield* request.kind === "allow"
        ? notices.allowEditing
        : notices.reportBlockedGesture(request.key);
    }),
  { concurrent: true },
);

export const makeLibraryTagNamesCommand = () =>
  viewRuntime.fn(
    (request: { key: string; complete: (names: readonly string[]) => void }) =>
      Effect.gen(function* () {
        const zoteroReads = yield* ZoteroReads;
        return yield* libraryTagNames(zoteroReads, request.key);
      }).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() =>
            request.complete(exit._tag === "Success" ? exit.value : []),
          ),
        ),
      ),
    { concurrent: true },
  );

export const openExcerptDemandCommand = viewRuntime.fn(() =>
  Effect.flatMap(ExcerptDisplays, (display) => display.open),
);
export const refreshExcerptDisplayCommand = viewRuntime.fn(() =>
  Effect.flatMap(ExcerptDisplays, (display) => display.refresh),
);

export const annotationInsert = (request: AnnotationInsertRequest) =>
  Effect.flatMap(AnnotationNoteActions, (notes) => notes.insert(request));

export type CitationRead =
  | { kind: "read"; citation: AnnotationCitation }
  | { kind: "inert-template"; message: string }
  | { kind: "failed" };

export const readCitation = (key: string) =>
  Effect.flatMap(AnnotationNoteActions, (notes) => notes.citation(key)).pipe(
    Effect.map((citation): CitationRead =>
      citation.kind === "inert-template"
        ? citation
        : { kind: "read", citation },
    ),
    recover(
      (cause) =>
        Effect.logWarning("Copy citation could not read the annotation").pipe(
          Effect.annotateLogs({
            annotationKey: key,
            error: Cause.squash(cause),
          }),
        ),
      Effect.succeed<CitationRead>({ kind: "failed" }),
    ),
    withLogCategory("views", "annot-view"),
  );
