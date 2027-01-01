import type {
  CitationOccurrence,
  DocumentCitationSet,
} from "#obsidian/citation-index/service.ts";
import type { DocumentPresentationFailure } from "#obsidian/pandoc/document-presentation.ts";
import type { ReferencesSelection } from "#obsidian/references/atoms.ts";
import type {
  ReferenceEntry,
  RenderedReference,
} from "#obsidian/references/entries.ts";
import type {
  ReferencesState,
  ReferencesFormatting,
} from "#obsidian/references/state.ts";
import type { ShiftRun } from "#worker/citation-index/citation-anchors.ts";
import { Cause, Effect, Option, Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { createContext, useContext } from "react";

import { viewRuntime } from "@zotlit/obsidian-kit/view-atoms.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import {
  zoteroReadyAtom,
  zoteroRevisionAtom,
} from "@zotlit/zotero-reads/client/atoms.ts";

import type { CopyBibliographySnapshot } from "./actions.ts";

import { citationLookupStateAtom } from "#obsidian/citation-index/atoms.ts";
import { lookupAnswerKey } from "#obsidian/citation-index/lookup-service.ts";
import {
  CitationIndex,
  citationsEqual,
  documentCitationErrorsEqual,
} from "#obsidian/citation-index/service.ts";
import { citationTextRevisionAtom } from "#obsidian/citation-text/atoms.ts";
import { CitationText } from "#obsidian/citation-text/service.ts";
import { samePresentation } from "#obsidian/pandoc/document-presentation.ts";
import { BibliographyRender } from "#obsidian/pandoc/render-cache.ts";
import {
  noteMetadataRevisionAtom,
  referencesSelectionAtom,
} from "#obsidian/references/atoms.ts";
import {
  buildReferenceEntries,
  renderedEntries,
} from "#obsidian/references/entries.ts";
import {
  minimalReferencesState,
  referencesContent,
  referencesCopyState,
} from "#obsidian/references/state.ts";
import { shiftedPosition } from "#worker/citation-index/citation-anchors.ts";

interface ReferencesDocument extends ReferencesSelection {
  readonly set: DocumentCitationSet | null;
}
interface FollowedReferences extends ReferencesDocument {
  readonly shifts: readonly (readonly ShiftRun[])[];
}
interface ReferencesRender {
  readonly document: ReferencesDocument | null;
  readonly generation: number;
  readonly entrySerials: boolean;
  readonly entries: readonly ReferenceEntry[];
  readonly rendered: ReadonlyMap<string, RenderedReference>;
  readonly entryMarkers: boolean | null;
  readonly formatting: ReferencesFormatting;
  readonly formattingFailed: boolean;
  readonly documentPresentationError: DocumentPresentationFailure | null;
}
const EMPTY_RENDER: ReferencesRender = {
  document: null,
  generation: 0,
  entrySerials: false,
  entries: [],
  rendered: new Map(),
  entryMarkers: null,
  formatting: "pending",
  formattingFailed: false,
  documentPresentationError: null,
};

const lookupAnswerKeyAtom = Atom.map(citationLookupStateAtom, lookupAnswerKey);

export function makeReferencesModel() {
  const cursors = Atom.make<Readonly<Record<string, number>>>({});
  const scanned = viewRuntime.atom((get) => {
    const selection = get(referencesSelectionAtom);
    get(lookupAnswerKeyAtom);
    const retryFailure = () => {
      if (
        Option.exists(
          get.self<AsyncResult.AsyncResult<unknown, unknown>>(),
          (result) => AsyncResult.isFailure(result) && !result.waiting,
        )
      )
        get.refreshSelf();
    };
    get.subscribe(citationLookupStateAtom, retryFailure);
    get.subscribe(zoteroRevisionAtom, retryFailure);
    const { file } = selection;
    if (file) get.subscribe(noteMetadataRevisionAtom(file.path), retryFailure);
    const followed: Stream.Stream<
      FollowedReferences | null,
      unknown,
      CitationIndex | CitationText
    > = !selection.ready
      ? Stream.make(null)
      : file
        ? Stream.unwrap(
            Effect.gen(function* () {
              const index = yield* CitationIndex;
              const text = yield* CitationText;
              yield* text.holdList(file.path);
              return Stream.map(
                index.followDocument(file),
                ({ set, shifts }) => ({
                  ...selection,
                  set,
                  shifts,
                }),
              );
            }),
          )
        : Stream.make({ ...selection, set: null, shifts: [] });
    return followed.pipe(
      Stream.tapCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logWarning(
              "Could not read the citations of the active note",
              cause,
            ).pipe(
              Effect.annotateLogs({ path: selection.path }),
              withLogCategory("references"),
            ),
      ),
    );
  });
  const scanFailed = Atom.make((get) => {
    const result = get(scanned);
    return AsyncResult.isFailure(result) && !result.waiting;
  });
  const shifts = Atom.make((get): readonly (readonly ShiftRun[])[] =>
    Option.match(AsyncResult.value(get(scanned)), {
      onNone: () => [],
      onSome: (followed) => followed?.shifts ?? [],
    }),
  );
  const document = Atom.make((get): ReferencesDocument | null => {
    const result = get(scanned);
    const previous = Option.getOrNull(get.self<ReferencesDocument | null>());
    if (AsyncResult.isFailure(result)) return previous;
    const next = Option.getOrElse(AsyncResult.value(result), () => previous);
    return sameDocument(previous, next) ? previous : next;
  });
  const loaded = viewRuntime.atom((get) => {
    const current = get(document);
    if (current?.path) get(citationTextRevisionAtom(current.path));
    get(zoteroRevisionAtom);
    const previous = get.self<AsyncResult.AsyncResult<ReferencesRender>>().pipe(
      Option.flatMap((result) => AsyncResult.value(result)),
      Option.getOrElse(() => EMPTY_RENDER),
    );
    return loadReferences(current, previous);
  });
  const state = Atom.make((get): ReferencesState => {
    const result = get(loaded);
    const render = Option.getOrElse(
      AsyncResult.value(result),
      () => EMPTY_RENDER,
    );
    const selection = get(referencesSelectionAtom);
    const current = get(document);
    const status = get(citationLookupStateAtom).status;
    const path = render.document?.path ?? null;
    const formatting = AsyncResult.isFailure(result)
      ? "failed"
      : result.waiting ||
          current !== render.document ||
          selection.path !== path ||
          (render.document &&
            !samePresentation(
              selection.presentation,
              render.document.presentation,
            ))
        ? "pending"
        : render.formatting;
    const failedScan = get(scanFailed);
    const content = referencesContent({
      scanFailed: failedScan,
      known:
        render.document !== null && render.document.path === selection.path,
      noteOpen: selection.path !== null,
      entries: render.entries,
      formatting,
      dbReady: get(zoteroReadyAtom),
    });
    return {
      content,
      entries: render.entries,
      listMode:
        render.entryMarkers === null
          ? { kind: "minimal" }
          : {
              kind: "bibliography",
              hasEntryMarkers: render.entryMarkers,
              entrySerials: render.entrySerials,
            },
      formattingFailed:
        AsyncResult.isFailure(result) || render.formattingFailed,
      documentPresentationError: render.documentPresentationError,
      citekeyResolution: status === "pending" ? null : status,
      copy:
        content === "loading"
          ? { kind: "blocked", reason: "pending" }
          : failedScan
            ? { kind: "blocked", reason: "scan-failed" }
            : referencesCopyState({
                path,
                generation: render.generation,
                entries: render.entries,
                formatting,
              }),
    };
  });
  const snapshot = Atom.make((get): CopyBibliographySnapshot | null => {
    const current = get(state);
    return current.copy.kind === "ready"
      ? {
          ...current.copy.target,
          entries: current.entries
            .filter((entry) => entry.kind === "rendered")
            .map(({ marker, content }) => ({ marker, content })),
        }
      : null;
  });
  return { cursors, scanned, shifts, loaded, state, snapshot };
}
export type ReferencesModel = ReturnType<typeof makeReferencesModel>;

export function holdReferencesModel(
  registry: AtomRegistry.AtomRegistry,
  model: ReferencesModel,
): () => void {
  const releases = [registry.mount(model.cursors), registry.mount(model.state)];
  return () => {
    for (const release of releases) release();
  };
}

export const advanceOccurrence =
  (id: string, count: number) =>
  (
    cursors: Readonly<Record<string, number>>,
  ): Readonly<Record<string, number>> =>
    count === 0
      ? cursors
      : { ...cursors, [id]: ((cursors[id] ?? -1) + 1) % count };

export function shiftedOccurrence(
  shifts: readonly (readonly ShiftRun[])[],
  occurrence: CitationOccurrence,
): CitationOccurrence {
  let { position } = occurrence;
  for (const runs of shifts) {
    const next = shiftedPosition(runs, position);
    if (!next) return occurrence;
    position = next;
  }
  return position === occurrence.position
    ? occurrence
    : { ...occurrence, position };
}

function sameDocument(
  a: ReferencesDocument | null,
  b: ReferencesDocument | null,
): boolean {
  return (
    a === b ||
    (!!a &&
      !!b &&
      a.path === b.path &&
      samePresentation(a.presentation, b.presentation) &&
      (a.set === b.set ||
        (a.set?.lookup.revision === b.set?.lookup.revision &&
          citationsEqual(a.set?.citations ?? [], b.set?.citations ?? []) &&
          documentCitationErrorsEqual(
            a.set?.errors ?? [],
            b.set?.errors ?? [],
          ))))
  );
}

function loadReferences(
  document: ReferencesDocument | null,
  previous: ReferencesRender,
) {
  const citations = document?.set?.citations ?? [];
  const errors = document?.set?.errors ?? [];
  const heldRender =
    previous.document &&
    document &&
    previous.document.path === document.path &&
    samePresentation(previous.document.presentation, document.presentation)
      ? previous
      : EMPTY_RENDER;
  const first: ReferencesRender = {
    ...heldRender,
    document,
    generation: previous.generation + 1,
    entries: buildReferenceEntries(citations, {
      bibliography: { entries: heldRender.rendered, complete: false },
      errors,
    }),
    formatting: "pending",
  };
  const read = Effect.gen(function* () {
    if (!document?.set || !document.path)
      return {
        ...first,
        entrySerials: false,
        rendered: new Map(),
        entryMarkers: null,
        formatting: "unavailable" as const,
        formattingFailed: false,
        documentPresentationError: null,
      };
    const declared = document.presentation;
    const minimal = (
      failed: boolean,
      error: DocumentPresentationFailure | null,
    ): ReferencesRender => ({
      ...first,
      entries: minimalReferencesState({
        citations,
        errors,
        formattingFailed: failed,
      }).entries,
      rendered: new Map(),
      entryMarkers: null,
      entrySerials: false,
      formatting: failed ? "failed" : "unavailable",
      formattingFailed: failed,
      documentPresentationError: error,
    });
    if (declared.kind !== "read") return minimal(false, declared);
    const { styleId } = declared.presentation;
    const missingStyle = (): DocumentPresentationFailure | null =>
      typeof styleId !== "string"
        ? null
        : declared.profileStyle
          ? {
              kind: "unusable",
              property: "profile-style",
              styleId,
              ...declared.profileStyle,
            }
          : { kind: "unusable", property: "style" };
    const { database, sources } = document.set;
    if (
      database === "unreadable" ||
      !citations.some(
        ({ indexedKey }) => indexedKey !== null && sources.has(indexedKey),
      )
    ) {
      if (typeof styleId === "string") {
        const renders = yield* BibliographyRender;
        if (!(yield* renders.styleAvailable(declared.presentation)))
          return minimal(false, missingStyle());
      }
      return {
        ...first,
        rendered: new Map(),
        entries: buildReferenceEntries(citations, {
          errors,
          bibliography: { entries: new Map(), complete: true },
        }),
        entryMarkers: false,
        entrySerials: false,
        formatting: "complete" as const,
        formattingFailed: false,
        documentPresentationError: null,
      };
    }
    const text = yield* CitationText;
    const result = yield* text.read(document.path, {
      includeBibliography: true,
    });
    if (!result) return minimal(true, null);
    const held = yield* text.peek(document.path, { includeBibliography: true });
    const failed = held?.status === "failed";
    if (!result.bibliography) return minimal(failed, missingStyle());
    const formatted = renderedEntries(result.bibliography.entries);
    return {
      ...first,
      entrySerials: result.entrySerials,
      rendered: formatted,
      entries: buildReferenceEntries(citations, {
        bibliography: { entries: formatted, complete: true },
        errors,
      }),
      entryMarkers: result.bibliography.hasEntryMarkers,
      formattingFailed: failed,
      formatting:
        held?.status === "revalidating"
          ? "pending"
          : failed
            ? "failed"
            : "complete",
      documentPresentationError: null,
    } satisfies ReferencesRender;
  }).pipe(withLogCategory("references"));
  return Stream.concat(Stream.make(first), Stream.fromEffect(read));
}

export const ReferencesModelContext = createContext<ReferencesModel | null>(
  null,
);
export function useReferencesModel(): ReferencesModel {
  const model = useContext(ReferencesModelContext);
  if (!model)
    throw new Error(
      "useReferencesModel must be used within ReferencesModelContext",
    );
  return model;
}
