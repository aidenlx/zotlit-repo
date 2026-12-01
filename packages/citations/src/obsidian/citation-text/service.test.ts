import type {
  CitationTextFixture as CitationText,
  CitationTextFixtureDeps as CitationTextDeps,
} from "#__fixtures__/citation-text.ts";
import type {
  Citation,
  CitationOccurrence,
  DocumentCitationSet,
} from "#obsidian/citation-index/service.ts";
import type {
  BibliographyRequest,
  CitationEngine,
  RenderedCitation,
} from "#obsidian/pandoc/engine.ts";
import type { BibliographyRender } from "#obsidian/pandoc/render-cache.ts";
import type { IndexAnswer } from "#worker/citation-index/index-store.ts";
import { it } from "@effect/vitest";
import { Cause, Context, Exit } from "effect";
import { Effect, Stream } from "effect";
import { TestClock } from "effect/testing";
import type { EventRef, LinkCache } from "obsidian";
import { TFile } from "obsidian";
import { describe, expect, vi } from "vitest";

import type { HostSources } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import type { MetadataCacheSource } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import {
  FIELD_LITERATURE_NOTE_PROFILE,
  FIELD_ZOTERO_NOTE_KEY,
} from "@zotlit/plugin-kernel/constants.ts";
import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";
import { vaultError } from "@zotlit/plugin-kernel/vault-errors.ts";
import {
  queryClientsFixture,
  queryClientsOf,
} from "@zotlit/plugin-services/core/query-client/__fixtures__.ts";
import type { QueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";
import type { Held } from "@zotlit/plugin-services/core/query-client/service.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import type { PackBinaryApi } from "@zotlit/plugin-services/obsidian/managed-binary/pack-binary.ts";
import { lookupAnswer } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import {
  citedWorkSeed,
  inProcessReadsService,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import type { DocumentCitations, FormattedOccurrence } from "./present.ts";
import { citationKey, literalSummaryOf } from "./present.ts";

import { changeSignal, reached, record } from "#__fixtures__/change-signal.ts";
import { annotationRows } from "#__fixtures__/citation-index/annotations.ts";
import {
  createCitationIndexHarness,
  DatabaseStub,
  GROUP_LIBRARY_ID,
  MY_LIBRARY_ID,
} from "#__fixtures__/citation-index/test-harness.ts";
import {
  ALPHA_KEY,
  citation,
  firstText,
  literalOccurrences,
  noted,
  occurrenceTexts,
  rendered,
} from "#__fixtures__/citation-text.ts";
import { citationTextFixture } from "#__fixtures__/citation-text.ts";
import { OpenDocumentsStub } from "#__fixtures__/citation-text/open-documents.ts";
import { renderFailure } from "#__fixtures__/pandoc/render-cache.ts";
import { bibliographyRenderFixture } from "#__fixtures__/pandoc/render-cache.ts";
import { profileReader } from "#__fixtures__/profiles.ts";
import { defaults } from "#__fixtures__/settings.ts";
// @vitest-environment happy-dom
import { readReferenceSources } from "#obsidian/citation-index/sources.ts";
import { scanNote } from "#worker/citation-index/scan-note.ts";

const NOTE = Object.assign(new TFile(), { path: "note.md" });

const LIT_KEY = "BETA5678";

interface Harness {
  service: CitationText;
  citationRequests: { citations: readonly string[] }[];
  bibliographyRequests: string[][];
  progress: ReturnType<typeof changeSignal>;
  indexChanged: (path: string) => void;
  rendersInvalidated: () => void;
  resolutionChanged: () => void;
  citekeyResolutionChanged: () => void;
  deleteNote: () => void;
  queryClient: QueryClients["Service"] & AsyncDisposable;
  readonly itemReads: number;
  failNextItemRead: () => void;
  vault: MemoryVault;
  dispose: () => Promise<void>;
}

async function makeHarness({
  body,
  cited = [citation("alpha", ALPHA_KEY)],
  formats = true,
  formatCitations,
  bibliography,
  links = [],
  notes = {},
  frontmatter = {},
  settings = {},
  documentCitationSet,
  bibliographyRender,
  queryClient = queryClientsFixture(),
  workspace,
  openDocuments = workspace ? undefined : new OpenDocumentsStub(),
  context = Context.empty(),
}: {
  body: string;
  cited?: Citation[];
  formats?: boolean;
  formatCitations?: (
    citations: readonly string[],
    signal?: AbortSignal,
  ) => Promise<readonly RenderedCitation[] | null>;
  bibliography?: (ids: readonly string[]) => readonly string[] | null;
  links?: LinkCache[];
  notes?: Record<string, { citekey: string | undefined }>;
  frontmatter?: Record<string, unknown>;
  settings?: Partial<Settings>;
  documentCitationSet?: Pick<
    DocumentCitationSet,
    "occurrences" | "citations" | "errors"
  >;
  bibliographyRender?: CitationTextDeps["bibliographyRender"];
  queryClient?: QueryClients["Service"] & AsyncDisposable;
  workspace?: MemoryWorkspace;
  openDocuments?: OpenDocumentsStub;
  context?: Context.Context<never>;
}): Promise<Harness> {
  const citationRequests: { citations: readonly string[] }[] = [];
  const progress = changeSignal();
  const bibliographyRequests: string[][] = [];
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const native = new Map<string, ReturnType<typeof testEvent<unknown>>>();
  const stream = <A>(key: string): Stream.Stream<A> => {
    const source = native.get(key) ?? testEvent<unknown>();
    native.set(key, source);
    return source.stream as Stream.Stream<A>;
  };
  const fire = (key: string, payload?: unknown): void => {
    listeners.get(key)?.(payload);
    native.get(key)?.emit(payload);
  };
  const wikilinkOccurrences: CitationOccurrence[] =
    settings["citation.wikilink-citations"] === true
      ? scanNote(body).wikilinks
      : [];
  const set = documentCitationSet ?? {
    occurrences: [...literalOccurrences(body), ...wikilinkOccurrences].sort(
      (a, b) => a.position.start.offset - b.position.start.offset,
    ),
    citations: [
      ...cited,
      ...(wikilinkOccurrences.length > 0
        ? [
            {
              indexedKey: LIT_KEY,
              linkpath: wikilinkOccurrences[0]!.raw,
              refNumber: cited.length + 1,
              occurrences: wikilinkOccurrences.filter((occurrence) =>
                Object.hasOwn(notes, occurrence.raw),
              ),
            },
          ]
        : []),
    ],
    errors: [],
  };
  const metadataCache: MetadataCacheSource = {
    getFileCache: (file) => metadataCache.getCache(file.path),
    getCache: (path) =>
      path === NOTE.path
        ? { links, frontmatter }
        : { frontmatter: { "zotero-key": LIT_KEY } },
    resolvedLinks: {},
    getFirstLinkpathDest: (linkpath) =>
      Object.hasOwn(notes, linkpath)
        ? Object.assign(new TFile(), { path: `${linkpath}.md` })
        : null,
    onCleanCache: (callback) => callback(),
    on: (name, callback) => {
      listeners.set(`metadata:${name}`, (...args) =>
        Reflect.apply(callback, undefined, args),
      );
      return stubService<EventRef>("EventRef", {});
    },
    offref: () => {},
  };
  const vault = MemoryVault.with({
    cachedRead: () => Promise.resolve(body),
    getFileByPath: (path: string) =>
      present && path === NOTE.path ? NOTE : null,
  });
  const host: HostSources = { metadataCache, vault, workspace };

  let present = true;
  let itemReads = 0;
  let failNextItemRead = false;
  const reads = inProcessReadsService(
    memoryOpener(() => citedWorkSeed([ALPHA_KEY, LIT_KEY])).open,
    {
      wrap: (client) =>
        new Proxy(client, {
          get(target, key, receiver): unknown {
            if (key !== "ItemsByIndexedKeys")
              return Reflect.get(target, key, receiver);
            return (
              ...args: Parameters<ZoteroReadsClient["ItemsByIndexedKeys"]>
            ) =>
              Effect.suspend(() => {
                itemReads += 1;
                if (!failNextItemRead)
                  return target.ItemsByIndexedKeys(...args);
                failNextItemRead = false;
                return Effect.fail(
                  DbUnavailable.make({ message: "database is locked" }),
                );
              });
          },
        }),
    },
  );
  let lookupRevision = 0;
  const lookupState = () => ({
    status: "fresh" as const,
    revision: String(lookupRevision),
    stopped: false,
  });
  const service = citationTextFixture(
    {
      openDocuments,
      citationLookup: {
        current: Effect.sync(lookupState),
        changes: stream("lookup:changed").pipe(
          Stream.map(() => {
            lookupRevision++;
            return lookupState();
          }),
        ),
      },
      host,
      citationIndex: {
        getCitationDocument: () =>
          Effect.tryPromise({
            try: async () => ({
              source: body,
              citations: scanNote(body).citations,
              anchors: "",
              set: {
                ...set,
                ...(await reads.runtime.runPromise(
                  ZoteroReads.use((db) =>
                    readReferenceSources(db, set.citations),
                  ),
                )),
                syntaxes: {
                  citekey: "included" as const,
                  wikilink: "excluded" as const,
                  annotation: "included" as const,
                },
                omittedSyntaxes: [],
                coverage: "complete" as const,
                lookup: lookupAnswer(
                  {},
                  { [LIT_KEY]: Object.values(notes)[0]?.citekey ?? null },
                ),
              },
            }),
            catch: vaultError("cachedRead", NOTE.path),
          }),
        events: Stream.merge(
          stream<string>("index:changed").pipe(
            Stream.map((path) => ({ type: "changed" as const, path })),
          ),
          stream("index:membership-changed").pipe(
            Stream.map(() => ({ type: "membership-changed" as const })),
          ),
        ),
      },
      noteIndex: {
        changes: Stream.merge(
          stream<TFile>("notes:changed").pipe(
            Stream.map((file) => ({ type: "changed" as const, file })),
          ),
          stream("notes:indexed").pipe(
            Stream.map(() => ({ type: "indexed" as const })),
          ),
        ),
        whenIndexed: Effect.void,
      },
      bibliographyRender: bibliographyRender ?? {
        state: Effect.succeed({
          vaultPresentation: { styleId: null, locale: null },
          missingStyle: null,
        }),
        readCitations: (
          citations: readonly string[],
          _items: unknown,
          _options?: Parameters<
            BibliographyRender["Service"]["readCitations"]
          >[2],
        ) =>
          Effect.tryPromise({
            try: async (signal) => {
              citationRequests.push({ citations });
              const answer = formatCitations
                ? formatCitations(citations, signal)
                : formats
                  ? citations.map((source) => rendered(`«${source}»`))
                  : null;
              progress.notify();
              return await answer;
            },
            catch: renderFailure,
          }),
        readBibliography: (items: readonly { id: string }[]) =>
          Effect.tryPromise({
            try: async () => {
              const ids = items.map(({ id }) => id);
              bibliographyRequests.push(ids);
              const entries = bibliography ? bibliography(ids) : ids;
              return Promise.resolve(
                entries === null
                  ? null
                  : {
                      entries: entries.map((id) => ({
                        id,
                        marker: undefined,
                        content: [],
                      })),
                      hasEntryMarkers: false,
                    },
              );
            },
            catch: renderFailure,
          }),
        events: stream("render:invalidated").pipe(
          Stream.map(() => ({ _tag: "invalidated" as const })),
        ),
      },
      profile: profileReader({ ...defaults, ...settings }, metadataCache),
      queryClient,
    },
    context,
  );

  return {
    service,
    citationRequests,
    bibliographyRequests,
    progress,
    indexChanged: (path) => fire("index:changed", path),
    rendersInvalidated: () => fire("render:invalidated"),
    resolutionChanged: () => fire("notes:changed"),
    citekeyResolutionChanged: () => fire("lookup:changed"),
    deleteNote: () => {
      present = false;
      fire("metadata:deleted", NOTE);
    },
    queryClient,
    vault,
    get itemReads() {
      return itemReads;
    },
    failNextItemRead: () => {
      failNextItemRead = true;
    },
    dispose: async () => {
      await service[Symbol.asyncDispose]();
      await queryClient[Symbol.asyncDispose]();
      await reads[Symbol.asyncDispose]();
    },
  };
}

async function readText(service: CitationText): Promise<DocumentCitations> {
  let held = service.bridge.runSync(service.peek(NOTE.path));
  if (held === null) {
    await new Promise<void>((resolve) => {
      const unsubscribe = subscribe(
        service.runtime,
        service.events.pipe(Stream.filter((event) => event.type === "settled")),
        ({ path }) => {
          if (path !== NOTE.path) return;
          unsubscribe();
          resolve();
        },
      );
    });
    held = service.bridge.runSync(service.peek(NOTE.path));
  }
  if (held === null) throw new Error("citation text missing");
  await held.settled;
  return service.bridge.runSync(service.peek(NOTE.path))?.value ?? held.value;
}

function settled(
  h: Pick<Harness, "progress" | "queryClient">,
  assertion: () => void,
): Promise<void> {
  const off = h.queryClient.client
    .getQueryCache()
    .subscribe(() => h.progress.notify());
  return h.progress.untilPasses(assertion).finally(off);
}

describe("CitationText", () => {
  it.effect(
    "exposes settled startup state to a subscriber after acquisition",
    () =>
      Effect.promise(async () => {
        const h = await makeHarness({ body: "[@alpha]" });
        try {
          const state = await h.service.runtime.runPromise(
            Stream.runCollect(h.service.changes.pipe(Stream.take(1))),
          );
          expect(state).toEqual([{ startup: "ready", stopped: false }]);
          expect(h.citationRequests).toEqual([]);
          expect(
            h.service.bridge.runSync(h.service.peek(NOTE.path)),
          ).toBeNull();
          expect(
            (await h.service.bridge.runPromise(h.service.read(NOTE.path)))
              ?.formatted.size,
          ).toBe(1);
        } finally {
          await h.dispose();
        }
      }),
  );
  it.effect("renders a citation after a currency opener", () =>
    Effect.promise(async () => {
      const occurrence: CitationOccurrence = {
        kind: "citekey",
        raw: "alpha",
        position: {
          start: { line: 0, col: 4, offset: 4 },
          end: { line: 0, col: 10, offset: 10 },
        },
      };
      const h = await makeHarness({
        body: "$5 [@alpha] x$",
        documentCitationSet: {
          occurrences: [occurrence],
          citations: [{ ...citation("alpha"), occurrences: [occurrence] }],
          errors: [],
        },
      });
      try {
        const held = await h.service.bridge.runPromise(
          h.service.read(NOTE.path),
        );
        expect(firstText(held?.formatted.get("[@alpha]"))).toBe(
          "«[@ALPHA234]»",
        );
      } finally {
        await h.dispose();
      }
    }),
  );

  it.effect(
    "retries a failed resolution snapshot through a document read after the cooldown",
    () =>
      Effect.promise(async () => {
        await using cleanup = new AsyncDisposableStack();
        const db = new DatabaseStub({ readyImmediately: false });
        const h = cleanup.use(
          await createCitationIndexHarness(
            { "draft.md": "@doe2024" },
            { db, notes: false },
          ),
        );
        h.citekeys.error = new Error("snapshot database locked");
        db.settle();
        await h.lookup.bridge.runPromise(h.lookup.whenResolved);
        await expect(
          h.index.bridge.runPromise(h.index.getDocumentCitationSet(h.draft)),
        ).rejects.toThrow("snapshot database locked");
        const service = cleanup.use(
          citationTextFixture({
            openDocuments: new OpenDocumentsStub(),
            host: h.host,
            citationIndex: h.index,
            citationLookup: h.lookup,
            noteIndex: h.noteIndex,
            profile: profileReader(),
            queryClient: h.queryClient,
            bibliographyRender: {
              state: Effect.succeed({
                vaultPresentation: { styleId: null, locale: null },
                missingStyle: null,
              }),
              readCitations: (sources: readonly string[]) =>
                Effect.tryPromise({
                  try: async () => sources.map((source) => rendered(source)),
                  catch: renderFailure,
                }),
              readBibliography: () =>
                Effect.tryPromise({
                  try: async () => ({
                    entries: [],
                    hasEntryMarkers: false,
                  }),
                  catch: renderFailure,
                }),
              events: Stream.empty,
            } satisfies CitationTextDeps["bibliographyRender"],
          }),
        );

        expect(
          await service.bridge.runPromise(service.read(h.draft.path)),
        ).toBeNull();
        const reads = h.citekeys.calls.length;
        h.citekeys.error = null;
        expect(
          await service.bridge.runPromise(service.read(h.draft.path)),
        ).toBeNull();
        expect(h.citekeys.calls).toHaveLength(reads);
        h.passCooldown();

        expect(
          (await service.bridge.runPromise(service.read(h.draft.path)))
            ?.formatted.size,
        ).toBe(1);
        expect(service.bridge.runSync(service.peek(h.draft.path))?.status).toBe(
          "fresh",
        );
        expect(h.citekeys.calls.slice(reads)).toEqual([
          MY_LIBRARY_ID,
          GROUP_LIBRARY_ID,
        ]);
      }),
  );

  it.effect.each(["first read", "replacement"] as const)(
    "retries a failed item read after the cooldown for a %s",
    (kind) =>
      Effect.gen(function* () {
        const queryClient = yield* queryClientsOf();
        const context = yield* Effect.context<never>();
        return yield* Effect.promise(async () => {
          await using cleanup = new AsyncDisposableStack();
          const h = cleanup.adopt(
            await makeHarness({ body: "@alpha", queryClient, context }),
            (h) => h.dispose(),
          );
          const first =
            kind === "replacement"
              ? await h.service.bridge.runPromise(h.service.read(NOTE.path))
              : null;
          h.failNextItemRead();
          if (kind === "replacement") h.indexChanged(NOTE.path);

          expect(
            await h.service.bridge.runPromise(h.service.read(NOTE.path)),
          ).toBe(first);
          expect(
            h.service.bridge.runSync(h.service.peek(NOTE.path))?.status ?? null,
          ).toBe(kind === "replacement" ? "failed" : null);
          await h.service.bridge.runPromise(h.service.read(NOTE.path));
          expect(h.itemReads).toBe(kind === "replacement" ? 2 : 1);
          await queryClient.passCooldown();

          expect(
            (await h.service.bridge.runPromise(h.service.read(NOTE.path)))
              ?.formatted.size,
          ).toBe(1);
          expect(
            h.service.bridge.runSync(h.service.peek(NOTE.path))?.status,
          ).toBe("fresh");
          expect(h.itemReads).toBe(kind === "replacement" ? 3 : 2);
        });
      }),
  );

  it.effect.each([
    { kind: "first read", format: "citation" },
    { kind: "replacement", format: "citation" },
    { kind: "first read", format: "bibliography" },
    { kind: "replacement", format: "bibliography" },
  ] as const)(
    "retries a failed $format render after the cooldown for a $kind",
    ({ kind, format }) =>
      Effect.gen(function* () {
        const queryClient = yield* queryClientsOf();
        const context = yield* Effect.context<never>();
        return yield* Effect.promise(async () => {
          await using cleanup = new AsyncDisposableStack();
          let fails = kind === "first read";
          const renderCitations = vi.fn(async () => {
            if (fails && format === "citation")
              throw new Error("temporary render failure");
            return [
              format === "citation"
                ? rendered("Recovered citation")
                : noted(`@${ALPHA_KEY}`),
            ];
          });
          const renderBibliography = vi.fn(
            async ({ items }: BibliographyRequest) => {
              if (fails && format === "bibliography")
                throw new Error("temporary render failure");
              return items.map(({ id }) => ({
                id,
                marker: undefined,
                content: [],
              }));
            },
          );
          const failedRender =
            format === "citation" ? renderCitations : renderBibliography;
          const bibliographyRender = cleanup.use(
            await bibliographyRenderFixture(
              {
                queryClient,
                profile: { changes: Stream.empty },
                db: { events: Stream.empty },
                zoteroPref: { dataDir: "/unused", moves: Stream.empty },
                settings: {
                  current: Effect.succeed(defaults),
                  changes: Stream.empty,
                },
                pandocEngine: {
                  binary: stubService<PackBinaryApi<CitationEngine>>(
                    "PandocEngine",
                    {
                      current: Effect.succeed({
                        kind: "ready",
                        version: "3.10",
                      }),
                      changes: Stream.empty,
                      getEngine: Effect.succeed(
                        stubService<CitationEngine>("CitationEngine", {
                          renderCitations,
                          renderBibliography,
                        }),
                      ),
                    },
                  ),
                },
              },
              context,
            ),
          );
          const h = cleanup.adopt(
            await makeHarness({
              body: "@alpha",
              bibliographyRender,
              queryClient,
              context,
            }),
            (h) => h.dispose(),
          );
          const first =
            kind === "replacement"
              ? await h.service.bridge.runPromise(h.service.read(NOTE.path))
              : null;
          if (kind === "replacement") {
            fails = true;
            queryClient.bridge.runSync(
              queryClient.invalidate(["citation-render"]),
            );
            queryClient.bridge.runSync(
              queryClient.invalidate(["bibliography-render"]),
            );
            h.indexChanged(NOTE.path);
          }

          expect(
            await h.service.bridge.runPromise(h.service.read(NOTE.path)),
          ).toBe(first);
          expect(
            h.service.bridge.runSync(h.service.peek(NOTE.path))?.status ?? null,
          ).toBe(kind === "replacement" ? "failed" : null);
          fails = false;
          await h.service.bridge.runPromise(h.service.read(NOTE.path));
          expect(failedRender).toHaveBeenCalledTimes(
            kind === "replacement" ? 2 : 1,
          );
          await queryClient.passCooldown();

          const recovered = await h.service.bridge.runPromise(
            h.service.read(NOTE.path),
          );
          expect(recovered?.formatted.size).toBe(1);
          expect(recovered?.entrySerials).toBe(format === "bibliography");
          expect(
            h.service.bridge.runSync(h.service.peek(NOTE.path))?.status,
          ).toBe("fresh");
          expect(failedRender).toHaveBeenCalledTimes(
            kind === "replacement" ? 3 : 2,
          );
        });
      }),
  );

  it.effect(
    "hands the settled read to the surfaces, text and status alike",
    () =>
      Effect.promise(async () => {
        const { service, dispose } = await makeHarness({
          body: "Blah [@alpha].",
        });
        const settlements: (Held<DocumentCitations> | null)[] = [];
        subscribe(
          service.runtime,
          service.events.pipe(
            Stream.filter((event) => event.type === "settled"),
          ),
          ({ path, held }) => {
            if (path === NOTE.path) settlements.push(held);
          },
        );

        await readText(service);

        expect(settlements).toHaveLength(1);
        expect(settlements[0]).toMatchObject({ status: "fresh" });
        expect(firstText(settlements[0]!.value.formatted.get("[@alpha]"))).toBe(
          `«[@${ALPHA_KEY}]»`,
        );
        await dispose();
      }),
  );

  it.effect("reads one document once, however many surfaces ask", () =>
    Effect.promise(async () => {
      const { service, citationRequests, dispose } = await makeHarness({
        body: "One [@alpha].\n\nTwo [@alpha].",
      });

      await readText(service);
      await readText(service);

      expect(citationRequests).toHaveLength(1);
      await dispose();
    }),
  );

  it.effect("names each cited work by its summary", () =>
    Effect.promise(async () => {
      const { service, dispose } = await makeHarness({
        body: "Blah [@alpha].",
        formats: false,
      });

      const text = await readText(service);

      expect(literalSummaryOf(text)("alpha")).toBe("Zeta (2020)");
      expect(text.formatted.size).toBe(0);
      await dispose();
    }),
  );

  it.effect(
    "keeps a citation whose key reaches no item out of the render",
    () =>
      Effect.promise(async () => {
        const { service, citationRequests, dispose } = await makeHarness({
          body: "@ghost and [@ghost; @alpha].",
          cited: [citation("ghost", null)],
        });

        await readText(service);

        expect(citationRequests).toEqual([{ citations: [] }]);
        await dispose();
      }),
  );

  it.effect(
    "holds every occurrence of one source at the place the document writes it",
    () =>
      Effect.promise(async () => {
        const body = "First [@alpha]. Then [@alpha].";
        const { service, dispose } = await makeHarness({
          body,
          formatCitations: (sources) =>
            Promise.resolve(
              sources.map((source, index) =>
                rendered(index === 0 ? `«${source}»` : "ibid."),
              ),
            ),
        });

        const { formatted } = await readText(service);

        expect(formatted.get("[@alpha]")?.map(({ start }) => start)).toEqual([
          body.indexOf("[@alpha]"),
          body.lastIndexOf("[@alpha]"),
        ]);
        expect(occurrenceTexts(formatted.get("[@alpha]"))).toEqual([
          `«[@${ALPHA_KEY}]»`,
          "ibid.",
        ]);
        await dispose();
      }),
  );

  it.effect("withholds a generation whose render result is incomplete", () =>
    Effect.promise(async () => {
      const { service, dispose } = await makeHarness({
        body: "First [@alpha], then [see @alpha, p. 3].",
        formatCitations: async ([first]) => [rendered(`«${first}»`)],
      });

      const { formatted } = await readText(service);

      expect(formatted.size).toBe(0);
      await dispose();
    }),
  );
});

describe("CitationText over wikilink Citations", () => {
  const LIT = "literatures/alpha";
  const notes: Record<string, { citekey: string | undefined }> = {
    [LIT]: { citekey: "alpha" },
  };
  const WIKILINK_CITATIONS = { "citation.wikilink-citations": true } as const;

  function link(target: string, start: number, original?: string): LinkCache {
    const raw = original ?? `[[${target}]]`;
    return {
      link: target,
      original: raw,
      position: {
        start: { line: 0, col: start, offset: start },
        end: { line: 0, col: start + raw.length, offset: start + raw.length },
      },
    };
  }

  it.effect.each([
    { target: LIT, citekey: "alpha", spelling: "alpha" },
    {
      target: "literatures/Doe.v.Roe",
      citekey: undefined,
      spelling: "Doe.v.Roe",
    },
  ])(
    "renders a fragment-carrying wikilink to $target as the citekey cluster it equals",
    ({ target, citekey, spelling }) =>
      Effect.promise(async () => {
        const body = `Claim [[${target}#cite:locator=4]].`;
        const { service, citationRequests, dispose } = await makeHarness({
          body,
          cited: [],
          links: [link(`${target}#cite:locator=4`, body.indexOf("[["))],
          notes: { [target]: { citekey } },
          settings: WIKILINK_CITATIONS,
        });

        const { formatted } = await readText(service);

        expect(citationRequests).toEqual([
          { citations: [`[@${LIT_KEY}, {p. 4}]`] },
        ]);
        expect(
          firstText(
            formatted.get(
              citationKey({
                source: `[@${spelling}, {p. 4}]`,
                works: [LIT_KEY],
              }),
            ),
          ),
        ).toBe(`«[@${LIT_KEY}, {p. 4}]»`);
        await dispose();
      }),
  );

  it.effect("renders a Citation Run as one grouped citation", () =>
    Effect.promise(async () => {
      const body = `Both [[${LIT}#cite:locator=4]]; [[${LIT}]].`;
      const first = body.indexOf("[[");
      const { service, citationRequests, dispose } = await makeHarness({
        body,
        cited: [],
        links: [
          link(`${LIT}#cite:locator=4`, first),
          link(LIT, body.lastIndexOf("[[")),
        ],
        notes,
        settings: WIKILINK_CITATIONS,
      });

      await readText(service);

      expect(citationRequests).toEqual([
        { citations: [`[@${LIT_KEY}, {p. 4}; @${LIT_KEY}]`] },
      ]);
      await dispose();
    }),
  );

  it.effect(
    "keeps a fragment-less member in the render context while presentation is off",
    () =>
      Effect.promise(async () => {
        const body = `Claim [[${LIT}]].`;
        const { service, citationRequests, dispose } = await makeHarness({
          body,
          cited: [],
          links: [link(LIT, body.indexOf("[["))],
          notes,
          settings: {
            "citation.wikilink-citations": true,
            "citation.show-formatted": false,
          },
        });

        await readText(service);

        expect(citationRequests).toEqual([{ citations: [`[@${LIT_KEY}]`] }]);
        await dispose();
      }),
  );

  it.effect("renders both syntaxes in one batch, in document order", () =>
    Effect.promise(async () => {
      const body = `Wikilink [[${LIT}#cite:locator=5]] then citekey [@alpha, p. 6].`;
      const { service, citationRequests, dispose } = await makeHarness({
        body,
        links: [link(`${LIT}#cite:locator=5`, body.indexOf("[["))],
        notes,
        settings: WIKILINK_CITATIONS,
      });

      await readText(service);

      expect(citationRequests).toEqual([
        { citations: [`[@${LIT_KEY}, {p. 5}]`, `[@${ALPHA_KEY}, p. 6]`] },
      ]);
      await dispose();
    }),
  );

  it.effect(
    "keeps a Citation no Pandoc source can name out of the render",
    () =>
      Effect.promise(async () => {
        const SPACED = "literatures/Doe 2020";
        const body = `Claim [[${SPACED}]].`;
        const { service, citationRequests, dispose } = await makeHarness({
          body,
          cited: [],
          links: [link(SPACED, body.indexOf("[["))],
          notes: { [SPACED]: { citekey: undefined } },
          settings: WIKILINK_CITATIONS,
        });

        await readText(service);

        expect(citationRequests).toEqual([{ citations: [] }]);
        await dispose();
      }),
  );

  it.effect("summarizes a wikilink-cited work under the Item it names", () =>
    Effect.promise(async () => {
      const body = `Claim [[${LIT}]].`;
      const { service, dispose } = await makeHarness({
        body,
        cited: [],
        links: [link(LIT, body.indexOf("[["))],
        notes,
        settings: WIKILINK_CITATIONS,
        formats: false,
      });

      const { summaries } = await readText(service);

      expect(summaries.get(LIT_KEY)).toBe("Zeta (2020)");
      await dispose();
    }),
  );

  it.effect("keeps a derived citekey out of the literal join", () =>
    Effect.promise(async () => {
      const body = `Claim [[${LIT}]], and @alpha reaches nothing.`;
      const { service, dispose } = await makeHarness({
        body,
        cited: [citation("alpha", null)],
        links: [link(LIT, body.indexOf("[["))],
        notes,
        settings: WIKILINK_CITATIONS,
        formats: false,
      });

      const text = await readText(service);

      expect(text.summaries.get(LIT_KEY)).toBe("Zeta (2020)");
      expect(literalSummaryOf(text)("alpha")).toBeUndefined();
      await dispose();
    }),
  );
});

describe("CitationText staleness", () => {
  it.effect(
    "does not publish a generation superseded while its render was running",
    () =>
      Effect.promise(async () => {
        let finishFirst:
          | ((value: readonly RenderedCitation[]) => void)
          | undefined;
        let generation = 0;
        const {
          queryClient,
          progress,
          service,
          citationRequests,
          indexChanged,
          dispose,
        } = await makeHarness({
          body: "Blah [@alpha].",
          formatCitations: async () => {
            generation += 1;
            if (generation === 1) {
              return new Promise((resolve) => {
                finishFirst = resolve;
              });
            }
            return [rendered("fresh")];
          },
        });

        service.bridge.runSync(service.peek(NOTE.path));
        await progress.until(() => citationRequests.length >= 1);
        expect(citationRequests).toHaveLength(1);
        indexChanged(NOTE.path);
        service.bridge.runSync(service.peek(NOTE.path));
        await progress.until(() => citationRequests.length >= 2);
        expect(citationRequests).toHaveLength(2);
        finishFirst?.([rendered("stale")]);

        await settled({ progress, queryClient }, () =>
          expect(
            firstText(
              service.bridge
                .runSync(service.peek(NOTE.path))
                ?.value.formatted.get("[@alpha]"),
            ),
          ).toBe("fresh"),
        );
        await dispose();
      }),
  );

  it.effect("answers a synchronous caller only once the read settled", () =>
    Effect.promise(async () => {
      const { service, dispose } = await makeHarness({
        body: "Blah [@alpha].",
      });

      service.bridge.runSync(service.peek(NOTE.path));
      expect(service.bridge.runSync(service.peek(NOTE.path))).toBeNull();
      await readText(service);

      expect(
        service.bridge
          .runSync(service.peek(NOTE.path))
          ?.value.formatted.get("[@alpha]"),
      ).toBeDefined();
      await dispose();
    }),
  );

  it.effect(
    "keeps a document's text when its own citations changed, and says so",
    () =>
      Effect.promise(async () => {
        const { progress, service, citationRequests, indexChanged, dispose } =
          await makeHarness({ body: "Blah [@alpha]." });
        await readText(service);
        const changed: string[] = [];
        subscribe(
          service.runtime,
          service.events.pipe(
            Stream.filter((event) => event.type === "changed"),
            Stream.map((event) => event.path),
          ),
          record(changed),
        );

        indexChanged(NOTE.path);

        expect(changed).toEqual([NOTE.path]);
        expect(
          service.bridge
            .runSync(service.peek(NOTE.path))
            ?.value.formatted.get("[@alpha]"),
        ).toBeDefined();
        await progress.until(() => citationRequests.length >= 2);
        expect(citationRequests).toHaveLength(2);
        await reached(changed, 1);
        expect(changed).toEqual([NOTE.path]);
        await dispose();
      }),
  );

  it.effect(
    "keeps every document's text when the renders go stale, and says so",
    () =>
      Effect.promise(async () => {
        const { service, rendersInvalidated, dispose } = await makeHarness({
          body: "Blah [@alpha].",
        });
        await readText(service);
        let invalidated = 0;
        subscribe(
          service.runtime,
          service.events.pipe(
            Stream.filter((event) => event.type === "invalidated"),
            Stream.map(() => undefined),
          ),
          () => (invalidated += 1),
        );

        rendersInvalidated();

        expect(
          service.bridge
            .runSync(service.peek(NOTE.path))
            ?.value.formatted.get("[@alpha]"),
        ).toBeDefined();
        expect(invalidated).toBe(1);
        await dispose();
      }),
  );

  it.effect("serves the stale text until the fresh read lands", () =>
    Effect.promise(async () => {
      let generation = 0;
      let finishFresh:
        | ((value: readonly RenderedCitation[]) => void)
        | undefined;
      const { progress, service, rendersInvalidated, dispose } =
        await makeHarness({
          body: "Blah [@alpha].",
          formatCitations: () => {
            generation += 1;
            if (generation === 1) return Promise.resolve([rendered("stale")]);
            return new Promise((resolve) => {
              finishFresh = resolve;
            });
          },
        });
      await readText(service);
      const changed: string[] = [];
      subscribe(
        service.runtime,
        service.events.pipe(
          Stream.filter((event) => event.type === "changed"),
          Stream.map((event) => event.path),
        ),
        record(changed),
      );

      rendersInvalidated();
      expect(
        firstText(
          service.bridge
            .runSync(service.peek(NOTE.path))
            ?.value.formatted.get("[@alpha]"),
        ),
      ).toBe("stale");
      await progress.until(() => finishFresh !== undefined);
      expect(
        firstText(
          service.bridge
            .runSync(service.peek(NOTE.path))
            ?.value.formatted.get("[@alpha]"),
        ),
      ).toBe("stale");

      finishFresh!([rendered("fresh")]);
      await reached(changed, 1);
      expect(changed).toEqual([NOTE.path]);
      expect(
        firstText(
          service.bridge
            .runSync(service.peek(NOTE.path))
            ?.value.formatted.get("[@alpha]"),
        ),
      ).toBe("fresh");
      await dispose();
    }),
  );

  it.effect(
    "replaces a held Profile failure when the document names another unavailable Profile",
    () =>
      Effect.promise(async () => {
        const frontmatter: Record<string, unknown> = {
          [FIELD_ZOTERO_NOTE_KEY]: "NOTE1234",
          [FIELD_LITERATURE_NOTE_PROFILE]: "Missing one",
        };
        const { service, indexChanged, dispose } = await makeHarness({
          body: "Blah [@alpha].",
          frontmatter,
        });
        expect(
          (await readText(service)).presentationFailure?.diagnostic.stamp,
        ).toBe("Missing one");
        const changed: string[] = [];
        subscribe(
          service.runtime,
          service.events.pipe(
            Stream.filter((event) => event.type === "changed"),
            Stream.map((event) => event.path),
          ),
          record(changed),
        );

        frontmatter[FIELD_LITERATURE_NOTE_PROFILE] = "Missing two";
        indexChanged(NOTE.path);
        expect(
          service.bridge.runSync(service.peek(NOTE.path))?.value
            .presentationFailure?.diagnostic.stamp,
        ).toBe("Missing one");

        await reached(changed, 2);
        expect(changed).toEqual([NOTE.path, NOTE.path]);
        expect(
          service.bridge.runSync(service.peek(NOTE.path))?.value
            .presentationFailure?.diagnostic.stamp,
        ).toBe("Missing two");
        await dispose();
      }),
  );

  it.effect("discards a read a second invalidation landed on", () =>
    Effect.promise(async () => {
      let generation = 0;
      const gates: ((value: readonly RenderedCitation[]) => void)[] = [];
      const {
        queryClient,
        progress,
        service,
        citationRequests,
        rendersInvalidated,
        dispose,
      } = await makeHarness({
        body: "Blah [@alpha].",
        formatCitations: () => {
          generation += 1;
          if (generation === 1) return Promise.resolve([rendered("v1")]);
          return new Promise((resolve) => {
            gates.push(resolve);
          });
        },
      });
      await readText(service);

      rendersInvalidated();
      service.bridge.runSync(service.peek(NOTE.path));
      await progress.until(() => citationRequests.length >= 2);
      expect(citationRequests).toHaveLength(2);
      rendersInvalidated();
      gates[0]!([rendered("v2")]);
      await settled({ progress, queryClient }, () => {
        expect(
          firstText(
            service.bridge
              .runSync(service.peek(NOTE.path))
              ?.value.formatted.get("[@alpha]"),
          ),
        ).toBe("v1");
        expect(citationRequests).toHaveLength(3);
      });
      gates[1]!([rendered("v3")]);
      await settled({ progress, queryClient }, () =>
        expect(
          firstText(
            service.bridge
              .runSync(service.peek(NOTE.path))
              ?.value.formatted.get("[@alpha]"),
          ),
        ).toBe("v3"),
      );
      await dispose();
    }),
  );

  it.effect(
    "revalidates a stale document once, however many surfaces peek",
    () =>
      Effect.promise(async () => {
        const {
          progress,
          service,
          citationRequests,
          rendersInvalidated,
          dispose,
        } = await makeHarness({ body: "Blah [@alpha]." });
        await readText(service);

        rendersInvalidated();
        service.bridge.runSync(service.peek(NOTE.path));
        service.bridge.runSync(service.peek(NOTE.path));

        await progress.until(() => citationRequests.length >= 2);
        expect(citationRequests).toHaveLength(2);
        expect(service.bridge.runSync(service.peek(NOTE.path))).not.toBeNull();
        expect(citationRequests).toHaveLength(2);
        await dispose();
      }),
  );

  it.effect("answers a load after invalidation with a fresh read", () =>
    Effect.promise(async () => {
      let generation = 0;
      const { service, rendersInvalidated, dispose } = await makeHarness({
        body: "Blah [@alpha].",
        formatCitations: (sources) => {
          generation += 1;
          const text = generation === 1 ? "stale" : "fresh";
          return Promise.resolve(sources.map(() => rendered(text)));
        },
      });
      await readText(service);

      rendersInvalidated();
      const text = await readText(service);

      expect(firstText(text.formatted.get("[@alpha]"))).toBe("fresh");
      expect(
        firstText(
          service.bridge
            .runSync(service.peek(NOTE.path))
            ?.value.formatted.get("[@alpha]"),
        ),
      ).toBe("fresh");
      await dispose();
    }),
  );

  it.effect(
    "keeps the one document whose own file changed until its fresh read lands",
    () =>
      Effect.promise(async () => {
        let generation = 0;
        let finishFresh:
          | ((value: readonly RenderedCitation[]) => void)
          | undefined;
        const { progress, service, indexChanged, dispose } = await makeHarness({
          body: "Blah [@alpha].",
          formatCitations: () => {
            generation += 1;
            if (generation === 1) return Promise.resolve([rendered("stale")]);
            return new Promise((resolve) => {
              finishFresh = resolve;
            });
          },
        });
        await readText(service);
        const changed: string[] = [];
        subscribe(
          service.runtime,
          service.events.pipe(
            Stream.filter((event) => event.type === "changed"),
            Stream.map((event) => event.path),
          ),
          record(changed),
        );

        indexChanged(NOTE.path);

        expect(changed).toEqual([NOTE.path]);
        expect(
          firstText(
            service.bridge
              .runSync(service.peek(NOTE.path))
              ?.value.formatted.get("[@alpha]"),
          ),
        ).toBe("stale");
        await progress.until(() => finishFresh !== undefined);
        expect(
          firstText(
            service.bridge
              .runSync(service.peek(NOTE.path))
              ?.value.formatted.get("[@alpha]"),
          ),
        ).toBe("stale");

        finishFresh!([rendered("fresh")]);
        await reached(changed, 2);
        expect(changed).toEqual([NOTE.path, NOTE.path]);
        expect(
          firstText(
            service.bridge
              .runSync(service.peek(NOTE.path))
              ?.value.formatted.get("[@alpha]"),
          ),
        ).toBe("fresh");
        await dispose();
      }),
  );

  it.effect(
    "discards a document whose own file changed before its first read settled",
    () =>
      Effect.promise(async () => {
        let finishFirst:
          | ((value: readonly RenderedCitation[]) => void)
          | undefined;
        const { progress, service, citationRequests, indexChanged, dispose } =
          await makeHarness({
            body: "Blah [@alpha].",
            formatCitations: () =>
              new Promise((resolve) => {
                finishFirst = resolve;
              }),
          });
        service.bridge.runSync(service.peek(NOTE.path));
        await progress.until(() => finishFirst !== undefined);
        const changed: string[] = [];
        subscribe(
          service.runtime,
          service.events.pipe(
            Stream.filter((event) => event.type === "changed"),
            Stream.map((event) => event.path),
          ),
          (path) => changed.push(path),
        );

        indexChanged(NOTE.path);

        expect(service.bridge.runSync(service.peek(NOTE.path))).toBeNull();
        expect(changed).toEqual([NOTE.path]);
        expect(citationRequests).toHaveLength(1);
        await dispose();
      }),
  );

  it.effect("keeps a document held when another file changed", () =>
    Effect.promise(async () => {
      const { service, indexChanged, dispose } = await makeHarness({
        body: "Blah [@alpha].",
      });
      await readText(service);
      const events: string[] = [];
      subscribe(
        service.runtime,
        service.events.pipe(
          Stream.filter((event) => event.type === "changed"),
          Stream.map((event) => event.path),
        ),
        () => events.push("changed"),
      );
      subscribe(
        service.runtime,
        service.events.pipe(
          Stream.filter((event) => event.type === "invalidated"),
          Stream.map(() => undefined),
        ),
        () => events.push("invalidated"),
      );

      indexChanged("somewhere/else.md");

      expect(service.bridge.runSync(service.peek(NOTE.path))).not.toBeNull();
      expect(events).toEqual([]);
      await dispose();
    }),
  );

  it.effect(
    "keeps every document's text when a Literature Note moves, and says so",
    () =>
      Effect.promise(async () => {
        const { service, resolutionChanged, dispose } = await makeHarness({
          body: "Blah [@alpha].",
        });
        await readText(service);
        let invalidated = 0;
        subscribe(
          service.runtime,
          service.events.pipe(
            Stream.filter((event) => event.type === "invalidated"),
            Stream.map(() => undefined),
          ),
          () => (invalidated += 1),
        );

        resolutionChanged();

        expect(service.bridge.runSync(service.peek(NOTE.path))).not.toBeNull();
        expect(invalidated).toBe(1);
        await dispose();
      }),
  );

  it.effect("invalidates held text on lookup changes until disposed", () =>
    Effect.promise(async () => {
      await using cleanup = new AsyncDisposableStack();
      const { service, citekeyResolutionChanged, dispose } = await makeHarness({
        body: "Blah [@alpha].",
      });
      cleanup.defer(dispose);
      await readText(service);
      let invalidated = 0;
      subscribe(
        service.runtime,
        service.events.pipe(
          Stream.filter((event) => event.type === "invalidated"),
          Stream.map(() => undefined),
        ),
        () => (invalidated += 1),
      );

      citekeyResolutionChanged();

      expect(service.bridge.runSync(service.peek(NOTE.path))).not.toBeNull();
      expect(invalidated).toBe(1);
      await service[Symbol.asyncDispose]();

      citekeyResolutionChanged();
      expect(invalidated).toBe(1);
    }),
  );

  it.effect(
    "answers a read of a document deleted while it ran with nothing",
    () =>
      Effect.promise(async () => {
        const gate = Promise.withResolvers<readonly RenderedCitation[]>();
        const {
          progress,
          service,
          queryClient,
          deleteNote,
          citationRequests,
          dispose,
        } = await makeHarness({
          body: "Blah [@alpha].",
          formatCitations: () => gate.promise,
        });

        const reading = service.bridge.runPromise(service.read(NOTE.path));
        await progress.until(() => citationRequests.length >= 1);
        expect(citationRequests).toHaveLength(1);
        deleteNote();
        gate.resolve([rendered("gone")]);

        expect(await reading).toBeNull();
        expect(
          queryClient.client.getQueryState(["citation-text", NOTE.path]),
        ).toBeUndefined();
        expect(service.bridge.runSync(service.peek(NOTE.path))).toBeNull();
        await dispose();
      }),
  );

  it.effect("reads a document again after it was dropped", () =>
    Effect.promise(async () => {
      const { service, citationRequests, indexChanged, dispose } =
        await makeHarness({ body: "Blah [@alpha]." });
      await readText(service);

      indexChanged(NOTE.path);
      await readText(service);

      expect(citationRequests).toHaveLength(2);
      expect(service.bridge.runSync(service.peek(NOTE.path))).not.toBeNull();
      await dispose();
    }),
  );

  describe("retention", () => {
    const GC_MS = 5 * 60 * 1000;
    const held = (h: Harness) =>
      h.queryClient.client.getQueryState(["citation-text", NOTE.path]);

    async function retained(open: (docs: OpenDocumentsStub) => void) {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout"],
        shouldAdvanceTime: true,
      });
      const openDocuments = new OpenDocumentsStub();
      open(openDocuments);
      const h = await makeHarness({ body: "Blah [@alpha].", openDocuments });
      await readText(h.service);
      return {
        ...h,
        openDocuments,
        dispose: async () => {
          vi.useRealTimers();
          await h.dispose();
        },
      };
    }

    it.live("keeps an open document's text past the collection time", () =>
      Effect.promise(async () => {
        const h = await retained((docs) => docs.open(NOTE.path));

        vi.advanceTimersByTime(GC_MS * 2);

        expect(held(h)).toBeDefined();
        expect(
          h.service.bridge.runSync(h.service.peek(NOTE.path)),
        ).not.toBeNull();
        await h.dispose();
      }),
    );

    it.live("lets the text of a document never opened expire", () =>
      Effect.promise(async () => {
        const h = await retained(() => undefined);

        vi.advanceTimersByTime(GC_MS);

        expect(held(h)).toBeUndefined();
        await h.dispose();
      }),
    );

    it.live("lets the text expire once the last leaf showing it closes", () =>
      Effect.promise(async () => {
        const h = await retained((docs) => {
          docs.open(NOTE.path);
          docs.open(NOTE.path);
        });

        h.openDocuments.close(NOTE.path);
        vi.advanceTimersByTime(GC_MS);
        expect(held(h)).toBeDefined();

        h.openDocuments.close(NOTE.path);
        vi.advanceTimersByTime(GC_MS - 1);
        expect(held(h)).toBeDefined();
        vi.advanceTimersByTime(1);
        expect(held(h)).toBeUndefined();
        await h.dispose();
      }),
    );

    it.live("releases the old path when an open document is renamed", () =>
      Effect.promise(async () => {
        const h = await retained((docs) => docs.open(NOTE.path));

        h.openDocuments.rename(NOTE.path, "renamed.md");
        vi.advanceTimersByTime(GC_MS);

        expect(held(h)).toBeUndefined();
        await h.dispose();
      }),
    );

    it.live(
      "drops an open document's text at once when the file is deleted",
      () =>
        Effect.promise(async () => {
          const h = await retained((docs) => docs.open(NOTE.path));

          h.deleteNote();

          expect(held(h)).toBeUndefined();
          await h.dispose();
        }),
    );

    it.effect("pins an open document without reading it", () =>
      Effect.promise(async () => {
        const openDocuments = new OpenDocumentsStub();
        const h = await makeHarness({ body: "Blah [@alpha].", openDocuments });

        openDocuments.open(NOTE.path);
        await settled(h, () => expect(held(h)?.fetchStatus).toBe("idle"));
        expect(h.citationRequests).toHaveLength(0);
        await h.dispose();
      }),
    );

    it.effect("releases every pin on unload", () =>
      Effect.promise(async () => {
        const openDocuments = new OpenDocumentsStub();
        openDocuments.open(NOTE.path);
        const h = await makeHarness({ body: "Blah [@alpha].", openDocuments });
        await readText(h.service);
        const query = h.queryClient.client
          .getQueryCache()
          .find({ queryKey: ["citation-text", NOTE.path], exact: true });
        expect(query?.getObserversCount()).toBe(1);

        await h.service[Symbol.asyncDispose]();

        expect(query?.getObserversCount()).toBe(0);
        await h.dispose();
      }),
    );

    it.effect(
      "pins a document a workspace Markdown leaf shows, until the leaf closes",
      () =>
        Effect.promise(async () => {
          const workspace = new MemoryWorkspace();
          await using cleanup = new AsyncDisposableStack();
          const h = cleanup.adopt(
            await makeHarness({ body: "Blah [@alpha].", workspace }),
            (h) => h.dispose(),
          );
          const observers = () =>
            h.queryClient.client
              .getQueryCache()
              .find({ queryKey: ["citation-text", NOTE.path], exact: true })
              ?.getObserversCount() ?? 0;

          workspace.openMarkdownEditor(NOTE.path);
          workspace.trigger("layout-change");
          await settled(h, () => expect(held(h)?.fetchStatus).toBe("idle"));
          expect(observers()).toBe(1);
          expect(h.citationRequests).toHaveLength(0);

          workspace.leaves.delete("markdown");
          workspace.open(null);
          await settled(h, () => expect(observers()).toBe(0));
        }),
    );

    it.effect(
      "releases the old path when the vault renames a document a workspace leaf shows",
      () =>
        Effect.promise(async () => {
          const workspace = new MemoryWorkspace();
          await using cleanup = new AsyncDisposableStack();
          const h = cleanup.adopt(
            await makeHarness({ body: "Blah [@alpha].", workspace }),
            (h) => h.dispose(),
          );
          const observers = () =>
            h.queryClient.client
              .getQueryCache()
              .find({ queryKey: ["citation-text", NOTE.path], exact: true })
              ?.getObserversCount() ?? 0;

          const view = workspace.openMarkdownEditor(NOTE.path);
          workspace.trigger("layout-change");
          await settled(h, () => expect(observers()).toBe(1));

          h.vault.rename(view.file!, "renamed.md");
          await settled(h, () => expect(observers()).toBe(0));
        }),
    );
  });
});

function firstSerials(
  held: readonly FormattedOccurrence[] = [],
): readonly (number | undefined)[] | undefined {
  return held[0]?.serials;
}

describe("CitationText Entry Serials", () => {
  const CLUSTER = "[@alpha; @beta]";
  const TWO_WORKS = [citation("alpha", ALPHA_KEY), citation("beta", LIT_KEY)];

  it.effect(
    "stands one serial per cited work in for the note a style writes",
    () =>
      Effect.promise(async () => {
        const { service, bibliographyRequests, dispose } = await makeHarness({
          body: `Both ${CLUSTER}.`,
          cited: TWO_WORKS,
          formatCitations: (sources) => Promise.resolve(sources.map(noted)),
        });

        const { formatted, entrySerials } = await readText(service);

        expect(entrySerials).toBe(true);
        expect(firstSerials(formatted.get(CLUSTER))).toEqual([1, 2]);
        expect(bibliographyRequests).toHaveLength(1);
        await dispose();
      }),
  );

  it.effect("numbers the works of a citation however it names them", () =>
    Effect.promise(async () => {
      const { service, dispose } = await makeHarness({
        body: `Both ${CLUSTER}.`,
        cited: TWO_WORKS,
        formatCitations: () =>
          Promise.resolve([
            {
              ...noted(`[@${ALPHA_KEY}; @${LIT_KEY}]`),
              citations: [
                { id: ALPHA_KEY, mode: "author-in-text" as const },
                { id: LIT_KEY, mode: "suppress-author" as const },
              ],
            },
          ]),
      });

      const { formatted } = await readText(service);

      expect(firstSerials(formatted.get(CLUSTER))).toEqual([1, 2]);
      await dispose();
    }),
  );

  it.effect("leaves the slot of a work the bibliography left out empty", () =>
    Effect.promise(async () => {
      const { service, dispose } = await makeHarness({
        body: `Both ${CLUSTER}.`,
        cited: TWO_WORKS,
        formatCitations: (sources) => Promise.resolve(sources.map(noted)),
        bibliography: (ids) => ids.slice(1),
      });

      const { formatted } = await readText(service);

      expect(firstSerials(formatted.get(CLUSTER))).toEqual([undefined, 1]);
      await dispose();
    }),
  );

  it.effect(
    "leaves every slot empty when no bibliography can be rendered",
    () =>
      Effect.promise(async () => {
        const { service, dispose } = await makeHarness({
          body: `Both ${CLUSTER}.`,
          cited: TWO_WORKS,
          formatCitations: (sources) => Promise.resolve(sources.map(noted)),
          bibliography: () => null,
        });

        const { formatted, entrySerials } = await readText(service);

        expect(entrySerials).toBe(true);
        expect(firstSerials(formatted.get(CLUSTER))).toEqual([
          undefined,
          undefined,
        ]);
        await dispose();
      }),
  );

  it.effect("keeps an in-text style's document off serials", () =>
    Effect.promise(async () => {
      const { service, bibliographyRequests, dispose } = await makeHarness({
        body: `Both ${CLUSTER}.`,
        cited: TWO_WORKS,
      });

      const { formatted, entrySerials } = await readText(service);

      expect(entrySerials).toBe(false);
      expect(firstSerials(formatted.get(CLUSTER))).toEqual([]);
      expect(bibliographyRequests).toEqual([]);
      await dispose();
    }),
  );
});

it.effect("renders a document with one source read", () =>
  Effect.promise(async () => {
    await using h = await createCitationIndexHarness(
      { "draft.md": "[@doe2024]" },
      { zoteroRows: annotationRows },
    );
    await using service = citationTextFixture({
      host: h.host,
      citationIndex: h.index,
      citationLookup: h.lookup,
      noteIndex: h.noteIndex,
      profile: profileReader(),
      queryClient: h.queryClient,
      openDocuments: new OpenDocumentsStub(),
      bibliographyRender: {
        state: Effect.succeed({
          vaultPresentation: { styleId: null, locale: null },
          missingStyle: null,
        }),
        readCitations: (sources) =>
          Effect.tryPromise({
            try: async () => sources.map((source) => rendered(source)),
            catch: renderFailure,
          }),
        readBibliography: () =>
          Effect.tryPromise({
            try: async () => ({ entries: [], hasEntryMarkers: false }),
            catch: renderFailure,
          }),
        events: Stream.empty,
      } satisfies CitationTextDeps["bibliographyRender"],
    });
    const result = await service.bridge.runPromise(service.read(h.draft.path));
    expect(result?.formatted.size).toBe(1);
    expect(h.db.itemReads).toBe(1);
  }),
);

it.effect(
  "attaches streams before acquisition returns and keeps a throwing subscriber",
  () =>
    Effect.promise(async () => {
      const h = await makeHarness({ body: "[@alpha]" });
      try {
        const received = Promise.withResolvers<void>();
        let deliveries = 0;
        const off = subscribe(
          h.service.runtime,
          h.service.events.pipe(
            Stream.filter((event) => event.type === "invalidated"),
            Stream.map(() => undefined),
          ),
          () => {
            deliveries += 1;
            if (deliveries === 1) throw new Error("surface failed");
            if (deliveries === 2) received.resolve();
          },
        );
        h.rendersInvalidated();
        h.rendersInvalidated();
        await received.promise;
        expect(deliveries).toBe(2);
        off();
        h.rendersInvalidated();
        expect(deliveries).toBe(2);
      } finally {
        await h.dispose();
      }
    }),
);

it.effect("replays a failed startup and recovers the next host event", () =>
  Effect.promise(async () => {
    const documents = new OpenDocumentsStub();
    let failed = true;
    const paths = documents.paths.bind(documents);
    documents.paths = () => {
      if (failed) throw new Error("workspace unavailable");
      return paths();
    };
    const h = await makeHarness({
      body: "[@alpha]",
      openDocuments: documents,
    });
    try {
      const delivered = Promise.withResolvers<unknown>();
      const off = subscribe(
        h.service.runtime,
        h.service.changes,
        delivered.resolve,
      );
      expect(await delivered.promise).toEqual({
        startup: "failed",
        stopped: false,
      });
      off();
      let invalidations = 0;
      subscribe(
        h.service.runtime,
        h.service.events.pipe(
          Stream.filter((event) => event.type === "invalidated"),
          Stream.map(() => undefined),
        ),
        () => invalidations++,
      );
      h.rendersInvalidated();
      expect(invalidations).toBe(1);
      documents.open("other.md");
      failed = false;
      documents.open(NOTE.path);
      await settled(h, () =>
        expect(
          h.queryClient.client.getQueryState(["citation-text", NOTE.path])
            ?.fetchStatus,
        ).toBe("idle"),
      );
      expect(h.citationRequests).toEqual([]);
      expect(
        (await h.service.bridge.runPromise(h.service.read(NOTE.path)))
          ?.formatted.size,
      ).toBe(1);
    } finally {
      await h.dispose();
    }
  }),
);

it.effect(
  "aborts in-flight text on whole-runtime disposal and keeps released reads inert",
  () =>
    Effect.promise(async () => {
      const entered = Promise.withResolvers<AbortSignal>();
      const aborted = Promise.withResolvers<void>();
      const render = Promise.withResolvers<readonly RenderedCitation[]>();
      const h = await makeHarness({
        body: "[@alpha]",
        formatCitations: async (_citations, signal) => {
          entered.resolve(signal!);
          try {
            return await Effect.runPromise(
              Effect.promise(() => render.promise),
              { signal },
            );
          } finally {
            aborted.resolve();
          }
        },
      });
      try {
        const reading = h.service.bridge.runPromiseExit(
          h.service.read(NOTE.path),
        );
        const signal = await entered.promise;
        await h.service.runtime.dispose();
        await aborted.promise;
        expect(signal.aborted).toBe(true);
        const interrupted = await reading;
        expect(
          Exit.isFailure(interrupted) &&
            Cause.hasInterruptsOnly(interrupted.cause),
        ).toBe(true);
        expect(h.service.bridge.runSync(h.service.peek(NOTE.path))).toBeNull();
        expect(h.service.bridge.runSync(h.service.read(NOTE.path))).toBeNull();
        render.resolve([rendered("late")]);
        expect(h.citationRequests).toHaveLength(1);
        expect(h.service.bridge.runSync(h.service.current).stopped).toBe(true);
        expect(
          h.queryClient.client.getQueryState(["citation-text", NOTE.path]),
        ).toBeUndefined();
      } finally {
        render.resolve([]);
        await h.dispose();
      }
    }),
);

it.effect("retries a failed document render after the TestClock cooldown", () =>
  Effect.gen(function* () {
    const queryClient = yield* queryClientsOf();
    const context = yield* Effect.context<never>();
    let reads = 0;
    const h = yield* Effect.acquireRelease(
      Effect.promise(() =>
        makeHarness({
          body: "[@alpha]",
          queryClient,
          context,
          formatCitations: async () => {
            if (++reads === 1) throw new Error("render failed");
            return [rendered("recovered")];
          },
        }),
      ),
      (h) => Effect.promise(() => h.dispose()),
    );
    const readResult = yield* Effect.promise(() =>
      h.service.bridge.runPromise(h.service.read(NOTE.path)),
    );
    expect(readResult).toBeNull();
    const secondRead = yield* Effect.promise(() =>
      h.service.bridge.runPromise(h.service.read(NOTE.path)),
    );
    expect(secondRead).toBeNull();
    expect(reads).toBe(1);
    yield* TestClock.adjust(5001);
    const text = yield* Effect.promise(() =>
      h.service.bridge.runPromise(h.service.read(NOTE.path)),
    );
    expect(firstText(text?.formatted.get("[@alpha]"))).toBe("recovered");
    expect(reads).toBe(2);
  }),
);

it.effect("interrupts the caller while another surface shares the render", () =>
  Effect.promise(async () => {
    const entered = Promise.withResolvers<AbortSignal>();
    const render = Promise.withResolvers<readonly RenderedCitation[]>();
    const h = await makeHarness({
      body: "[@alpha]",
      formatCitations: (_sources, signal) => {
        entered.resolve(signal!);
        return render.promise;
      },
    });
    try {
      const caller = new AbortController();
      const cancelled = h.service.bridge.runPromiseExit(
        h.service.read(NOTE.path),
        { signal: caller.signal },
      );
      const sharedSignal = await entered.promise;
      const other = h.service.bridge.runPromise(h.service.read(NOTE.path));
      caller.abort();
      const interrupted = await cancelled;
      expect(
        Exit.isFailure(interrupted) &&
          Cause.hasInterruptsOnly(interrupted.cause),
      ).toBe(true);
      expect(sharedSignal.aborted).toBe(false);
      render.resolve([rendered("shared")]);
      expect(firstText((await other)?.formatted.get("[@alpha]"))).toBe(
        "shared",
      );
      expect(h.citationRequests).toHaveLength(1);
    } finally {
      render.resolve([]);
      await h.dispose();
    }
  }),
);

it.effect(
  "replays stopped state to a subscription made after runtime disposal",
  () =>
    Effect.gen(function* () {
      const h = yield* Effect.acquireRelease(
        Effect.promise(() => makeHarness({ body: "[@alpha]" })),
        (h) => Effect.promise(() => h.dispose()),
      );
      yield* Effect.promise(() => h.service.runtime.dispose());
      const items = yield* Stream.runCollect(h.service.changes);
      expect(items).toEqual([{ startup: "ready", stopped: true }]);
    }),
);

describe("CitationText over the stored citation record", () => {
  interface Requests {
    parse: number;
    index: number;
    document: number;
    records: number;
  }

  const noteStyle = (sources: readonly string[]) => {
    const seen = new Set<string>();
    return sources.map((source) => {
      const keys = scanNote(source).citekeys.map(({ raw }) => raw);
      const repeated = keys.every((key) => seen.has(key));
      for (const key of keys) seen.add(key);
      return rendered(repeated ? "Ibid." : `Full ${source}`);
    });
  };

  const numericStyle = (sources: readonly string[]) => {
    const numbers = new Map<string, number>();
    return sources.map((source) =>
      rendered(
        scanNote(source)
          .citekeys.map(({ raw }) => {
            if (!numbers.has(raw)) numbers.set(raw, numbers.size + 1);
            return `[${numbers.get(raw)}]`;
          })
          .join(""),
      ),
    );
  };

  async function openNote(
    body: string,
    {
      style = noteStyle,
      answer = (indexed) => indexed,
    }: {
      style?: (sources: readonly string[]) => RenderedCitation[];
      answer?: (indexed: IndexAnswer) => IndexAnswer;
    } = {},
  ) {
    const requests: Requests = { parse: 0, index: 0, document: 0, records: 0 };
    const renders: (readonly string[])[] = [];
    let hold: {
      entered: PromiseWithResolvers<void>;
      released: PromiseWithResolvers<void>;
      interrupted: boolean;
    } | null = null;
    const h = await createCitationIndexHarness(
      { "draft.md": body },
      {
        zoteroRows: annotationRows,
        wrapClient: (client) => ({
          ...client,
          parse: (request, isCurrent) => {
            requests.parse += 1;
            return client.parse(request, isCurrent);
          },
          index: (appId, request) => {
            requests.index += 1;
            return Effect.map(client.index(appId, request), (indexed) =>
              answer(indexed),
            );
          },
          document: (appId, path) => {
            requests.document += 1;
            const held = hold;
            hold = null;
            return held
              ? Effect.sync(() => held.entered.resolve()).pipe(
                  Effect.andThen(Effect.promise(() => held.released.promise)),
                  Effect.andThen(client.document(appId, path)),
                  Effect.onInterrupt(() =>
                    Effect.sync(() => {
                      held.interrupted = true;
                    }),
                  ),
                )
              : client.document(appId, path);
          },
          records: (appId, paths) => {
            requests.records += 1;
            return client.records(appId, paths);
          },
        }),
      },
    );
    h.workspace.layoutReady();
    await h.index.bridge.runPromise(h.index.whenIndexed);
    const service = citationTextFixture({
      host: h.host,
      citationIndex: h.index,
      citationLookup: h.lookup,
      noteIndex: h.noteIndex,
      profile: profileReader(),
      queryClient: h.queryClient,
      openDocuments: new OpenDocumentsStub(),
      bibliographyRender: {
        state: Effect.succeed({
          vaultPresentation: { styleId: null, locale: null },
          missingStyle: null,
        }),
        readCitations: (sources) =>
          Effect.sync(() => {
            renders.push(sources);
            return style(sources);
          }),
        readBibliography: () =>
          Effect.succeed({ entries: [], hasEntryMarkers: false }),
        events: Stream.empty,
      } satisfies CitationTextDeps["bibliographyRender"],
    });
    const read = () => service.bridge.runPromise(service.read(h.draft.path));
    const counted = () => ({
      ...requests,
      renders: renders.length,
      lookups: h.db.lookupRequests,
    });
    const before = counted();
    const opened = await read();
    return {
      h,
      service,
      opened,
      read,
      restart: () => Object.assign(before, counted()),
      holdNextDocument: () => {
        const held = {
          entered: Promise.withResolvers<void>(),
          released: Promise.withResolvers<void>(),
          interrupted: false,
        };
        hold = held;
        return held;
      },
      spent: () => {
        const now = counted();
        return Object.fromEntries(
          Object.entries(now).map(([name, count]) => [
            name,
            count - before[name as keyof typeof before],
          ]),
        );
      },
      edit: async (next: string) => {
        const changed = Promise.withResolvers<void>();
        const off = subscribe(
          service.runtime,
          service.events.pipe(
            Stream.filter(
              (event) =>
                event.type === "changed" && event.path === h.draft.path,
            ),
          ),
          () => changed.resolve(),
        );
        Object.assign(before, counted());
        h.metadataCache.change(h.draft, next);
        await changed.promise;
        off();
        return read();
      },
      [Symbol.asyncDispose]: async () => {
        await service[Symbol.asyncDispose]();
        await h[Symbol.asyncDispose]();
      },
    };
  }

  async function freshRender(
    body: string,
    style: (sources: readonly string[]) => RenderedCitation[],
  ) {
    await using fresh = await openNote(body, { style });
    return fresh.opened?.formatted;
  }

  const REPEATED = "Intro [@doe2024] and later [@doe2024] with [@roe2025].";

  it.effect(
    "shows only the newer document when a second read starts during a document stream",
    () =>
      Effect.promise(async () => {
        await using note = await openNote("See [@doe2024].");
        const first = note.holdNextDocument();
        note.h.metadataCache.change(note.h.draft, "See [@roe2025].");
        await note.h.index.bridge.runPromise(
          note.h.index.waitUntilSettled(1000),
        );
        const older = note.read();
        await first.entered.promise;

        const newer = await note.edit("See [@doe2024] and [@roe2025].");
        first.released.resolve();

        expect(first.interrupted).toBe(true);
        expect(newer?.formatted.size).toBe(2);
        expect((await older)?.formatted.size).toBe(2);
        expect((await note.read())?.formatted.size).toBe(2);
      }),
  );

  it.effect.each([
    { name: "a note style", style: noteStyle },
    { name: "a numeric style", style: numericStyle },
  ])(
    "keeps the text of each citation after text typed above it in $name, with no render",
    ({ style }) =>
      Effect.promise(async () => {
        await using note = await openNote(REPEATED, { style });
        const typed = `A new first sentence. ${REPEATED}`;
        const shown = await note.edit(typed);
        expect(note.spent()).toMatchObject({
          parse: 0,
          index: 1,
          document: 0,
          records: 0,
          renders: 0,
          lookups: 0,
        });
        expect(shown?.formatted).toEqual(await freshRender(typed, style));
      }),
  );

  it.effect(
    "renders the whole note again when a shift does not fit the held text",
    () =>
      Effect.promise(async () => {
        await using note = await openNote(REPEATED, {
          answer: (indexed) =>
            indexed.shifts
              ? { ...indexed, shifts: { ...indexed.shifts, from: "lost" } }
              : indexed,
        });
        const typed = `Typed. ${REPEATED}`;
        const shown = await note.edit(typed);
        expect(note.spent()).toMatchObject({ document: 1, renders: 1 });
        expect(shown?.formatted).toEqual(await freshRender(typed, noteStyle));
      }),
  );

  it.effect("renders a changed citation after one parse", () =>
    Effect.promise(async () => {
      await using note = await openNote(REPEATED);
      const cited = `${REPEATED} And [@roe2025].`;
      const shown = await note.edit(cited);
      expect(note.spent()).toMatchObject({
        parse: 0,
        index: 1,
        document: 1,
        renders: 1,
      });
      expect(shown?.formatted).toEqual(await freshRender(cited, noteStyle));
    }),
  );

  it.effect("reads an opened note from the stored record with no parse", () =>
    Effect.promise(async () => {
      await using note = await openNote(REPEATED);
      expect(note.spent()).toMatchObject({
        parse: 0,
        index: 0,
        document: 1,
        renders: 1,
      });
    }),
  );

  it.effect("renders the note again when its frontmatter changed", () =>
    Effect.promise(async () => {
      await using note = await openNote(REPEATED);
      const changed = Promise.withResolvers<void>();
      const off = subscribe(
        note.service.runtime,
        note.service.events.pipe(
          Stream.filter((event) => event.type === "changed"),
        ),
        () => changed.resolve(),
      );
      note.restart();
      note.h.metadataCache.setFrontmatter(note.h.draft, { tags: ["draft"] });
      await changed.promise;
      off();
      await note.read();
      expect(note.spent()).toMatchObject({ parse: 0, document: 1, renders: 1 });
    }),
  );

  it.effect.each([200, 20_000])(
    "answers a plain key in a note of %i lines with no read, Records or lookup",
    (lines) =>
      Effect.promise(async () => {
        const body = Array.from({ length: lines }, (_, line) =>
          line % 100 === 0 ? `Line ${line} cites [@doe2024].` : `Line ${line}.`,
        ).join("\n");
        await using note = await openNote(body);
        await note.edit(`x${body}`);
        expect(note.spent()).toMatchObject({
          parse: 0,
          index: 1,
          document: 0,
          records: 0,
          renders: 0,
          lookups: 0,
        });
      }),
  );
});
