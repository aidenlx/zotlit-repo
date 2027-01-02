import type { OpenDocuments } from "#core/citation-text/open-documents.ts";
import type { CitationGroup } from "#core/pandoc/citations.ts";
import type { ParsedNote } from "#obsidian/citation-index/parsed-note.ts";
import type {
  Citation,
  CitationOccurrence,
  DocumentCitationSet,
} from "#obsidian/citation-index/service.ts";
import type { CitationShifts } from "#worker/citation-index/citation-anchors.ts";
import type { NoteScanRecord } from "#worker/citation-index/scan-note.ts";
import { QueryObserver } from "@tanstack/query-core";
import {
  Cause,
  Context,
  Duration,
  Effect,
  Layer,
  PubSub,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import type { CachedMetadata, TFile } from "obsidian";

import type { CslItemData } from "@zotlit/db";
import { obsidianEvents } from "@zotlit/obsidian-kit/effect-obsidian-events.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { FIELD_ZOTERO_NOTE_KEY } from "@zotlit/plugin-kernel/constants.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { filterTag, forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import { FileNotFound } from "@zotlit/plugin-kernel/vault-errors.ts";
import {
  citationOfRun,
  citationRuns,
  wikilinkCitation,
} from "@zotlit/plugin-kernel/wikilink-citation.ts";
import { QueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";
import type { Held } from "@zotlit/plugin-services/core/query-client/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { formatPandocCitation } from "@zotlit/templates/pandoc-citation";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import type { DocumentCitations, FormattedOccurrence } from "./present.ts";
import { citationKey, presentedCitationEqual, readingKeys } from "./present.ts";
import { readingSource } from "./reading-source.ts";

import { mapsEqual } from "#core/citation-text/maps-equal.ts";
import { namedCitations } from "#core/pandoc/citations.ts";
import { CitationLookup } from "#obsidian/citation-index/lookup-service.ts";
import { compareCitationOrder } from "#obsidian/citation-index/scan.ts";
import { CitationIndex } from "#obsidian/citation-index/service.ts";
import { CitationParse } from "#obsidian/citation-parse/service.ts";
import {
  noteProfileFailure,
  documentPresentation,
} from "#obsidian/pandoc/document-presentation.ts";
import { holds } from "#obsidian/pandoc/inline-content.tsx";
import { ProfileStyles } from "#obsidian/pandoc/profile-styles.ts";
import { BibliographyRender } from "#obsidian/pandoc/render-cache.ts";
import { shiftedStart } from "#worker/citation-index/citation-anchors.ts";

export { type DocumentCitations } from "./present.ts";

const CITATION_TEXT = "citation-text";

const TEXT_GC_TIME = Duration.toMillis(Duration.minutes(5));

const NO_SERIALS: readonly undefined[] = [];

export type CitationTextEvent =
  | { readonly type: "changed"; readonly path: string }
  | {
      readonly type: "settled";
      readonly path: string;
      readonly held: Held<DocumentCitations> | null;
    }
  | { readonly type: "invalidated" };

export interface CitationTextState {
  readonly startup: "ready" | "failed";
  readonly stopped: boolean;
}

interface CitationReadOptions {
  includeBibliography?: boolean;
}

export class CitationText extends Context.Service<
  CitationText,
  {
    readonly current: Effect.Effect<CitationTextState>;
    readonly changes: Stream.Stream<CitationTextState>;
    readonly events: Stream.Stream<CitationTextEvent>;
    preview(
      file: TFile,
      note: ParsedNote,
    ): Effect.Effect<DocumentCitations | null>;
    holdList(path: string): Effect.Effect<void, never, Scope.Scope>;
    peek(
      path: string,
      options?: CitationReadOptions,
    ): Effect.Effect<Held<DocumentCitations> | null>;
    read(
      path: string,
      options?: CitationReadOptions,
    ): Effect.Effect<DocumentCitations | null>;
  }
>()("zotlit/citation-text/CitationText") {}

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    CitationText: CitationText;
  }
}

export const layerCitationText = (open?: OpenDocuments) =>
  Layer.effect(
    CitationText,
    Effect.gen(function* () {
      const metadata = yield* MetadataCache;
      const vault = yield* Vault;
      const workspace = yield* Workspace;
      const parser = yield* CitationParse;
      const index = yield* CitationIndex;
      const lookup = yield* CitationLookup;
      const notes = yield* NoteIndex;
      const renders = yield* BibliographyRender;
      const profiles = yield* ProfileStyles;
      const queries = yield* QueryClients;
      const scopeResult = yield* Scope.Scope;
      const scope = yield* Scope.fork(scopeResult);
      const bridge = yield* scopedBridge.pipe(Scope.provide(scope));
      const fileAt = (path: string) => vault.getFileByPath(path);
      const openPaths = Effect.suspend(() =>
        open
          ? Effect.sync(() => open.paths())
          : Effect.map(
              workspace.markdownViews,
              (views) =>
                new Set(views.flatMap(({ file }) => (file ? [file.path] : []))),
            ),
      );
      const pins = new Map<string, () => void>();
      const frontmatters = new Map<string, string>();
      const anchorsOf = new Map<string, string>();
      let stopped = false;
      const state = yield* SubscriptionRef.make<CitationTextState>({
        startup: "ready",
        stopped: false,
      });
      const bus = yield* Effect.acquireRelease(
        PubSub.unbounded<CitationTextEvent>(),
        (pubsub) => PubSub.shutdown(pubsub),
      ).pipe(Scope.provide(scope));
      const emit = (event: CitationTextEvent) => {
        if (!stopped) PubSub.publishUnsafe(bus, event);
      };
      const log = (
        level: "debug" | "warn",
        message: string,
        fields: Record<string, unknown> = {},
      ) =>
        (level === "debug"
          ? Effect.logDebug(message)
          : Effect.logWarning(message)
        ).pipe(Effect.annotateLogs(fields), withLogCategory("citation-text"));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          stopped = true;
        }).pipe(
          Effect.andThen(
            Effect.sync(() =>
              queries.client.removeQueries({ queryKey: [CITATION_TEXT] }),
            ),
          ),
          Effect.andThen(
            SubscriptionRef.update(state, (value) => ({
              ...value,
              stopped: true,
            })),
          ),
        ),
      );

      const readers = new Map<string, number>();
      const fetchDocument =
        (path: string) =>
        ({ signal }: { signal: AbortSignal }) =>
          bridge.runPromise(readPath(path, readers.has(path)), { signal });

      const holdList = Effect.fn("CitationText.holdList")(function* (
        path: string,
      ) {
        if (stopped) return;
        const first = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const count = readers.get(path) ?? 0;
            readers.set(path, count + 1);
            return count === 0;
          }),
          () =>
            Effect.sync(() => {
              const remaining = readers.get(path)! - 1;
              if (remaining === 0) readers.delete(path);
              else readers.set(path, remaining);
            }),
        );
        if (!first) return;
        const key = documentKey(path);
        const current = queries.client.getQueryState<DocumentCitations>(key);
        if (
          !current ||
          (current.fetchStatus === "idle" &&
            (!current.data || current.data.bibliography !== undefined))
        )
          return;
        yield* queries.invalidate(key);
        yield* Effect.forkIn(queries.ask(key, fetchDocument(path)), scope, {
          startImmediately: true,
        });
      });

      const query = (path: string, options?: CitationReadOptions) => {
        const answer = queries.read(documentKey(path), fetchDocument(path));
        return options?.includeBibliography
          ? Effect.scoped(Effect.andThen(holdList(path), answer))
          : answer;
      };

      const peek = Effect.fn("CitationText.peek")(function* (
        path: string,
        options?: CitationReadOptions,
      ) {
        if (stopped) return null;
        if ((yield* fileAt(path)) === null) {
          drop(path);
          return null;
        }
        yield* Effect.forkIn(query(path, options), scope, {
          startImmediately: true,
        });
        return yield* queries.peek<DocumentCitations>(documentKey(path));
      });

      const read = Effect.fn("CitationText.read")(function* (
        path: string,
        options?: CitationReadOptions,
      ) {
        if (stopped) return null;
        const text = yield* query(path, options);
        if (stopped) return null;
        if ((yield* fileAt(path)) !== null) return text;
        drop(path);
        return null;
      });

      const invalidate = Effect.fn("CitationText.invalidate")(function* (
        path?: string,
      ) {
        if (stopped) return;
        const queryKey =
          path === undefined ? [CITATION_TEXT] : documentKey(path);
        if (
          path !== undefined &&
          queries.client.getQueryState(queryKey) === undefined
        ) {
          return;
        }
        yield* queries.invalidate(queryKey);
        if (path === undefined) emit({ type: "invalidated" });
        else emit({ type: "changed", path });
      });

      const shift = Effect.fn("CitationText.shift")(function* (
        path: string,
        shifts: CitationShifts,
      ) {
        if (stopped) return;
        const key = documentKey(path);
        const state = queries.client.getQueryState<DocumentCitations>(key);
        if (!state || (state.isInvalidated && state.fetchStatus === "idle"))
          return;
        const moved =
          state.fetchStatus === "idle" &&
          state.data !== undefined &&
          anchorsOf.get(path) === shifts.from
            ? shiftedCitations(state.data, shifts.runs)
            : null;
        if (moved === null) return yield* invalidate(path);
        anchorsOf.set(path, shifts.to);
        queries.client.setQueryData(key, moved);
      });

      function frontmatterChanged(path: string, cache: CachedMetadata) {
        const held = frontmatters.get(path);
        return held !== undefined && held !== frontmatterOf(cache);
      }

      function drop(path: string): void {
        frontmatters.delete(path);
        anchorsOf.delete(path);
        pins.get(path)?.();
        pins.delete(path);
        queries.client.removeQueries({ queryKey: documentKey(path) });
      }

      const pinOpenDocuments = Effect.fn("CitationText.pinOpenDocuments")(
        function* () {
          if (stopped) return;
          const open = yield* openPaths;
          for (const [path, release] of pins) {
            if (open.has(path)) continue;
            release();
            pins.delete(path);
          }
          for (const path of open) {
            if (pins.has(path)) continue;
            const observer = new QueryObserver(queries.client, {
              queryKey: documentKey(path),
              enabled: false,
            });
            const unsubscribe = observer.subscribe(() => undefined);
            pins.set(path, () => {
              unsubscribe();
              observer.destroy();
            });
          }
        },
      );

      const readPath = Effect.fn("CitationText.readPath")(function* (
        path: string,
        includeBibliography: boolean,
      ) {
        const file = yield* fileAt(path);
        if (file === null)
          return yield* FileNotFound.make({ path, cause: undefined });
        return yield* readDocument(file, includeBibliography).pipe(
          Effect.tapError((error) =>
            log("warn", "Cannot read the citations of a document", {
              path,
              error,
            }),
          ),
        );
      });

      const readDocument = Effect.fn("CitationText.readDocument")(function* (
        file: TFile,
        includeBibliography: boolean,
        preview?: ParsedNote,
      ) {
        yield* notes.whenIndexed;
        const {
          source: body,
          citations: scanned,
          escapes,
          anchors,
          set,
        } = yield* preview
          ? index.previewDocument(file, preview)
          : index.getCitationDocument(file);
        const wikilinks = yield* wikilinkCitations(file, body, set);
        const literal = worksByCitekey(set.citations);
        if (set.database === "unreadable")
          return yield* DbUnavailable.make({
            message: "The Zotero database cannot be read",
          });
        const works = new Map(
          set.citations.flatMap(({ indexedKey }) => {
            const source =
              indexedKey === null ? undefined : set.sources.get(indexedKey);
            return source && indexedKey !== null
              ? [
                  [
                    indexedKey,
                    { csl: source.csl, summary: source.citationSummary },
                  ] as const,
                ]
              : [];
          }),
        );

        const written = [...wikilinks];
        for (const { indexedKey, occurrences } of set.citations) {
          if (indexedKey === null || !works.has(indexedKey)) continue;
          for (const occurrence of occurrences) {
            if (occurrence.kind !== "annotation") continue;
            written.push({
              occurrence,
              works: [indexedKey],
              identity: body.slice(
                occurrence.position.start.offset,
                occurrence.position.end.offset,
              ),
              start: occurrence.position.start.offset,
              source: formatPandocCitation([
                {
                  citationKey: indexedKey,
                  prefix: null,
                  suffix: null,
                  suppressAuthor: false,
                  locator:
                    occurrence.pageLabel == null
                      ? null
                      : { label: "p.", value: occurrence.pageLabel },
                },
              ]),
            });
          }
        }
        const placed = literalCitations({
          body,
          scanned,
          occurrences: set.occurrences,
          works: literal,
        });
        const mixed = written.length > 0;
        if (mixed) {
          const groups = yield* parser.parseWritten(
            written.map((citation) => citation.source),
          );
          written.forEach((citation, i) =>
            placed.push({ ...citation, pandoc: groups[i]! }),
          );
        }
        placed.sort((a, b) => compareCitationOrder(a.occurrence, b.occurrence));
        const citations = placed.flatMap((citation) => {
          const context = renderContextCitation(citation, works);
          return context === null ? [] : [context];
        });
        const sources = citations.map(({ renderSource }, index) =>
          mixed
            ? renderSource.map((item) => ({
                ...item,
                citationNoteNum: index + 1,
              }))
            : renderSource,
        );
        const items = [...works].map(([indexedKey, { csl }]) => ({
          ...csl,
          id: indexedKey,
        }));

        const cache = yield* metadata.fileCache(file);
        if (!preview) frontmatters.set(file.path, frontmatterOf(cache));
        const outcome = yield* profiles.outcome;
        const resolved =
          outcome.state === "ready" &&
          cache?.frontmatter?.[FIELD_ZOTERO_NOTE_KEY] !== undefined
            ? yield* profiles.profileOf(file)
            : null;
        const presented = documentPresentation(
          { getFileCache: () => cache },
          file,
          {
            outcome,
            profileOf: () => resolved!,
          },
        );
        const failure = noteProfileFailure(presented);
        const result =
          presented.kind === "read"
            ? yield* renders.read(
                {
                  notePath: file.path,
                  citations: sources,
                  items,
                  includeBibliography,
                },
                {
                  presentation: presented.presentation,
                  preview: preview !== undefined,
                },
              )
            : null;
        const rendered = result?.citations;
        const entrySerials =
          rendered?.some(({ content }) => holds(content, "Note")) ?? false;
        const order =
          entrySerials && result
            ? (result.entryOrder ?? result.entries.map(({ id }) => id))
            : null;
        const serials =
          order && new Map(order.map((id, index) => [id, index + 1]));

        const formatted = new Map<string, FormattedOccurrence[]>();
        if (rendered?.length === citations.length) {
          rendered.forEach((text, index) => {
            const { identity, start, complete } = citations[index]!;
            if (!complete || holds(text.content, "Image")) return;
            const occurrence: FormattedOccurrence = {
              start,
              text,
              serials:
                serials === null
                  ? NO_SERIALS
                  : text.citations.map(({ id }) => serials.get(id)),
            };
            const occurrences = formatted.get(identity);
            if (occurrences === undefined)
              formatted.set(identity, [occurrence]);
            else occurrences.push(occurrence);
          });
        }
        const reading = new Map<
          string,
          { source: string; ordinal: number }[]
        >();
        const ordinals = new Map<number, number>();
        for (const occurrences of formatted.values())
          occurrences.forEach(({ start }, i) => ordinals.set(start, i));
        for (const group of scanned) {
          if (group.display == null) continue;
          const source = body.slice(group.start, group.end);
          const ordinal = ordinals.get(group.start);
          if (ordinal === undefined) continue;
          for (const key of readingKeys(
            group.display,
            group.inFootnote === true,
          )) {
            const entries = reading.get(key) ?? [];
            entries.push({ source, ordinal });
            reading.set(key, entries);
          }
        }
        if (!preview) anchorsOf.set(file.path, anchors);
        yield* log("debug", "Document citations read", {
          path: file.path,
          citations: sources.length,
          wikilinks: wikilinks.length,
          items: items.length,
          entrySerials,
          formatted: [...formatted.values()].reduce(
            (count, occurrences) => count + occurrences.length,
            0,
          ),
        });
        return {
          ...(failure === undefined || failure.kind === "profiles-loading"
            ? {}
            : { presentationFailure: failure }),
          ...(includeBibliography
            ? {
                bibliography: result && {
                  entries: result.entries,
                  hasEntryMarkers: result.hasEntryMarkers,
                },
              }
            : {}),
          formatted,
          reading,
          placement: readingSource(body, scanned, escapes),
          entrySerials,
          summaries: new Map(
            [...works].map(([indexedKey, { summary }]) => [
              indexedKey,
              summary,
            ]),
          ),
          literalWorks: literal,
          lookup: set.lookup,
        };
      });

      const wikilinkCitations = Effect.fn("CitationText.wikilinkCitations")(
        function* (
          file: TFile,
          body: string,
          { occurrences, lookup, citations: grouped }: DocumentCitationSet,
        ) {
          const notes = new Map<
            string,
            { path: string; indexedKey: string; citationKey: string | null }
          >();
          for (const citation of grouped) {
            if (citation.indexedKey === null) continue;
            for (const occurrence of citation.occurrences) {
              if (occurrence.kind !== "wikilink") continue;
              const note = yield* metadata.firstLinkpathDest(
                occurrence.raw,
                file.path,
              );
              if (note)
                notes.set(occurrence.raw, {
                  path: note.path,
                  indexedKey: citation.indexedKey,
                  citationKey: lookup.citekeyOf(citation.indexedKey),
                });
            }
          }
          const context = {
            literatureNote: (linkpath: string) => notes.get(linkpath) ?? null,
            enabled: true,
          };

          const runs = citationRuns(
            occurrences.filter((occurrence) => occurrence.kind === "wikilink"),
            ({ raw, fragment }) =>
              wikilinkCitation(
                fragment === undefined ? raw : `${raw}#cite:${fragment}`,
                context,
              ),
            (previous, next) =>
              body.slice(
                previous.position.end.offset,
                next.position.start.offset,
              ),
          );

          const citations: Omit<PlacedCitation, "pandoc">[] = [];
          for (const run of runs) {
            const citation = citationOfRun(run);
            citations.push({
              occurrence: run[0]!.source,
              start: run[0]!.source.position.start.offset,
              source: citation.source,
              works: citation.works,
              identity: citationKey(citation),
            });
          }
          return citations;
        },
      );
      yield* Effect.gen(function* () {
        queries.client.setQueryDefaults([CITATION_TEXT], {
          gcTime: TEXT_GC_TIME,
          structuralSharing: (held, next) =>
            held !== undefined &&
            documentCitationsEqual(
              held as DocumentCitations,
              next as DocumentCitations,
            )
              ? held
              : next,
        });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const release of pins.values()) release();
            pins.clear();
          }),
        );
        const intake = yield* obsidianEvents<{ open: [] }>();
        yield* intake
          .consume(() => pinOpenDocuments())
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* forkEach(metadata.changes, (event) => {
          if (event._tag === "changed") {
            if (frontmatterChanged(event.file.path, event.cache))
              return invalidate(event.file.path);
          } else if (event._tag === "deleted") drop(event.file.path);
        });
        const reopen = intake.callback("open");
        if (open) {
          yield* Effect.acquireDisposable(
            Effect.sync(() => open.subscribe(reopen)),
          );
        } else {
          yield* forkEach(
            filterTag(workspace.changes, "layout-change", "file-open"),
            () => reopen(),
          );
          yield* forkEach(filterTag(vault.changes, "rename"), () => reopen());
        }
        yield* forkEach(queries.changes, (change) => {
          if (change.key[0] !== CITATION_TEXT) return;
          const path = pathOf(change.key);
          if (change.changed) emit({ type: "changed", path });
          emit({
            type: "settled",
            path,
            held: change.held as Held<DocumentCitations> | null,
          });
        });
        yield* forkEach(index.events, (event) => {
          if (event.type === "membership-changed") return invalidate();
          else if (event.type === "changed")
            return event.shifts
              ? shift(event.path, event.shifts)
              : invalidate(event.path);
        });
        yield* forkEach(notes.changes, (event) => {
          if (event.type === "changed" || event.type === "indexed")
            return invalidate();
        });
        let revision = (yield* lookup.current).revision;
        yield* forkEach(lookup.changes, (next) => {
          if (revision === next.revision) return;
          revision = next.revision;
          return invalidate();
        });
        yield* forkEach(renders.invalidated, () => invalidate());
        yield* pinOpenDocuments();
      }).pipe(
        Scope.provide(scope),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.gen(function* () {
                yield* SubscriptionRef.set(state, {
                  startup: "failed" as const,
                  stopped: false,
                });
                yield* Effect.logError(
                  "Could not start citation text",
                  cause,
                ).pipe(withLogCategory("citation-text"));
              }),
        ),
      );
      return {
        current: SubscriptionRef.get(state),
        changes: SubscriptionRef.changes(state).pipe(
          Stream.takeUntil((value) => value.stopped),
        ),
        events: Stream.fromPubSub(bus),
        preview: Effect.fn("CitationText.preview")(
          (file: TFile, note: ParsedNote) =>
            readDocument(file, false, note).pipe(
              Effect.orElseSucceed(() => null),
            ),
        ),
        holdList,
        peek,
        read,
      };
    }),
  );

function frontmatterOf(cache: CachedMetadata | null): string {
  return JSON.stringify(cache?.frontmatter ?? null);
}

function shiftedCitations(
  held: DocumentCitations,
  runs: CitationShifts["runs"],
): DocumentCitations | null {
  const formatted = new Map<string, FormattedOccurrence[]>();
  for (const [identity, occurrences] of held.formatted) {
    const moved: FormattedOccurrence[] = [];
    for (const occurrence of occurrences) {
      const start = shiftedStart(runs, occurrence.start);
      if (start === undefined) return null;
      moved.push({ ...occurrence, start });
    }
    formatted.set(identity, moved);
  }
  return { ...held, formatted };
}

function documentKey(path: string) {
  return [CITATION_TEXT, path];
}

function pathOf(key: readonly unknown[]): string {
  return String(key[1]);
}

interface CitedItem {
  csl: CslItemData;
  summary: string;
}

interface PlacedCitation {
  occurrence: CitationOccurrence;
  source: string;
  pandoc: CitationGroup;
  start: number;
  works: (string | null)[];
  identity: string;
}

interface RenderContextCitation {
  identity: string;
  start: number;
  renderSource: CitationGroup;
  complete: boolean;
}

function worksByCitekey(cited: readonly Citation[]): Map<string, string> {
  const works = new Map<string, string>();
  for (const { indexedKey, occurrences } of cited) {
    if (indexedKey === null) continue;
    for (const { kind, raw } of occurrences) {
      if (kind === "citekey" && !works.has(raw)) works.set(raw, indexedKey);
    }
  }
  return works;
}

function literalCitations({
  body,
  scanned,
  occurrences,
  works,
}: {
  body: string;
  scanned: NoteScanRecord["citations"];
  occurrences: readonly CitationOccurrence[];
  works: ReadonlyMap<string, string>;
}): PlacedCitation[] {
  const members = new Map(
    occurrences
      .filter((occurrence) => occurrence.kind === "citekey")
      .map((occurrence) => [occurrence.position.start.offset, occurrence]),
  );
  return scanned
    .filter(({ keys }) => keys.every((key) => members.has(key.start)))
    .map((parsed) => {
      const { start, end, keys } = parsed;
      const source = body.slice(start, end);
      return {
        start,
        source,
        occurrence: members.get(keys[0]!.start)!,
        pandoc: parsed.pandoc,
        identity: citationKey({ source }),
        works: keys.map((key) => works.get(key.citekey) ?? null),
      };
    });
}

function renderContextCitation(
  citation: PlacedCitation,
  works: ReadonlyMap<string, CitedItem>,
): RenderContextCitation | null {
  const ids = citation.works.map((indexedKey) =>
    indexedKey !== null && works.has(indexedKey) ? indexedKey : null,
  );
  if (ids.every((id) => id === null)) return null;

  return {
    identity: citation.identity,
    start: citation.start,
    renderSource: namedCitations(citation.pandoc, ids),
    complete: ids.every((id) => id !== null),
  };
}

function documentCitationsEqual(
  prev: DocumentCitations,
  next: DocumentCitations,
): boolean {
  return (
    prev.lookup.revision === next.lookup.revision &&
    prev.entrySerials === next.entrySerials &&
    JSON.stringify(prev.bibliography) === JSON.stringify(next.bibliography) &&
    profilePresentationFailuresEqual(
      prev.presentationFailure,
      next.presentationFailure,
    ) &&
    mapsEqual(prev.summaries, next.summaries, Object.is) &&
    mapsEqual(prev.literalWorks, next.literalWorks, Object.is) &&
    mapsEqual(prev.formatted, next.formatted, occurrencesEqual)
  );
}

function profilePresentationFailuresEqual(
  prev: DocumentCitations["presentationFailure"],
  next: DocumentCitations["presentationFailure"],
): boolean {
  if (prev === undefined || next === undefined) return prev === next;
  if (prev.kind === "profiles-failed")
    return next.kind === "profiles-failed" && prev.reason === next.reason;
  return (
    next.kind === "unusable" &&
    prev.target === next.target &&
    prev.diagnostic.code === next.diagnostic.code &&
    prev.diagnostic.hint === next.diagnostic.hint &&
    prev.diagnostic.recovery.action === next.diagnostic.recovery.action &&
    prev.diagnostic.stamp === next.diagnostic.stamp &&
    prev.diagnostic.path === next.diagnostic.path &&
    prev.diagnostic.indexedKey === next.diagnostic.indexedKey
  );
}

function occurrencesEqual(
  prev: readonly FormattedOccurrence[],
  next: readonly FormattedOccurrence[],
): boolean {
  return (
    prev.length === next.length &&
    prev.every(
      (occurrence, index) =>
        occurrence.start === next[index]!.start &&
        presentedCitationEqual(occurrence, next[index]!),
    )
  );
}
