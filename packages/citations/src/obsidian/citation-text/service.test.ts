import type {
  CitationTextFixture as CitationText,
  CitationTextFixtureDeps as CitationTextDeps,
} from "#__fixtures__/citation-text.ts";
import type { RenderedCitation } from "#core/pandoc/rendered.ts";
import type {
  Citation,
  CitationOccurrence,
  DocumentCitationSet,
} from "#obsidian/citation-index/service.ts";
import type { IndexAnswer } from "#worker/citation-index/index-store.ts";
import { it } from "@effect/vitest";
import { Context } from "effect";
import { Effect, Stream } from "effect";
import type { EventRef, LinkCache } from "obsidian";
import { TFile } from "obsidian";
import { describe, expect, vi } from "vitest";

import type { HostSources } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import type { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import type { MetadataCacheSource } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";
import { vaultError } from "@zotlit/plugin-kernel/vault-errors.ts";
import { testClock } from "@zotlit/plugin-services/__fixtures__/query-test-clock.ts";
import { queryClientsFixture } from "@zotlit/plugin-services/core/query-client/__fixtures__/query-client.ts";
import type { QueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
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
import {
  makeInProcessCitationEngine,
  spawnWithHandlers,
} from "#__fixtures__/citation-engine.ts";
import { groupLabel } from "#__fixtures__/citation-groups.ts";
import {
  annotationRows,
  annotationUri,
} from "#__fixtures__/citation-index/annotations.ts";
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
import {
  bibliographyRenderFixture,
  renderFailure,
} from "#__fixtures__/pandoc/render-cache.ts";
import { profileReader } from "#__fixtures__/profiles.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { ParsedNote } from "#obsidian/citation-index/parsed-note.ts";
import { readReferenceSources } from "#obsidian/citation-index/sources.ts";
import { loadCiteproc } from "#worker/citation-engine/citeproc.ts";
import { layerCitationEngineHandlers } from "#worker/citation-engine/handlers.ts";
import { scanNote } from "#worker/citation-index/scan-note.ts";

const NOTE = Object.assign(new TFile(), { path: "note.md" });

const LIT_KEY = "BETA5678";

interface Harness {
  service: CitationText;
  citationRequests: { citations: readonly string[] }[];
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
  secondNote,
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
  secondNote?: TFile;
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
      present && path === NOTE.path
        ? NOTE
        : secondNote?.path === path
          ? secondNote
          : null,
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
        read: ({ citations: groups = [], items }) =>
          Effect.tryPromise({
            try: async (signal) => {
              const citations = groups.map(groupLabel);
              citationRequests.push({ citations });
              const answer = formatCitations
                ? formatCitations(citations, signal)
                : formats
                  ? citations.map((source) => rendered(`«${source}»`))
                  : null;
              progress.notify();
              const formatted = await answer;
              if (!formatted) return null;
              const ids = items.map(({ id }) => id);
              const entries = bibliography ? bibliography(ids) : ids;
              return Promise.resolve(
                entries === null
                  ? null
                  : {
                      citations: formatted,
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
        invalidated: stream<void>("render:invalidated"),
      },
      profile: profileReader({ ...defaults, ...settings }, metadataCache),
      queryClient,
    },
    context,
  );

  return {
    service,
    citationRequests,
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
        body: "$5 [@alpha] x$6",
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
              read: ({ citations = [] }) =>
                Effect.succeed({
                  citations: citations.map((source) =>
                    rendered(groupLabel(source)),
                  ),
                  entries: [],
                  hasEntryMarkers: false,
                }),
              invalidated: Stream.empty,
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

  it.effect(
    "keeps the shown text through a failed render and renders again after the cooldown",
    () =>
      Effect.promise(async () => {
        const clock = testClock();
        let fail = false;
        const queries = queryClientsFixture(clock.now);
        const h = await makeHarness({
          body: "Blah [@alpha].",
          queryClient: queries,
          formatCitations: async (citations) => {
            if (fail) throw new Error("Simulated render failure");
            return citations.map((source) => rendered(`«${source}»`));
          },
        });
        try {
          const read = () =>
            h.service.bridge.runPromise(h.service.read(NOTE.path));
          const first = await read();
          expect(first?.formatted.size).toBe(1);

          fail = true;
          queries.bridge.runSync(
            queries.invalidate(["citation-text", NOTE.path]),
          );
          expect(await read()).toBe(first);
          expect(
            queries.bridge.runSync(queries.peek(["citation-text", NOTE.path]))
              ?.status,
          ).toBe("failed");

          fail = false;
          const requests = h.citationRequests.length;
          expect(await read()).toBe(first);
          expect(h.citationRequests).toHaveLength(requests);

          clock.passCooldown();
          expect(await read()).toBe(first);
          expect(h.citationRequests).toHaveLength(requests + 1);
          expect(
            queries.bridge.runSync(queries.peek(["citation-text", NOTE.path]))
              ?.status,
          ).toBe("fresh");
        } finally {
          await h.dispose();
        }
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

  it.effect("leaves a citation unformatted when an embed is in it", () =>
    Effect.promise(async () => {
      const { service, dispose } = await makeHarness({
        body: "[see ![[figure.png]] @alpha] and [@alpha]",
        formatCitations: async (citations) =>
          citations.map((source) =>
            source.includes("![[")
              ? {
                  content: [
                    {
                      t: "Image",
                      c: [["", ["wikilink"], []], [], ["figure.png", ""]],
                    },
                  ],
                  citations: [],
                }
              : rendered(source),
          ),
      });

      const { formatted } = await readText(service);

      expect([...formatted.keys()]).toEqual(["[@alpha]"]);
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

  it.effect(
    "places a footnote wikilink and citekey at the reference in written order",
    () =>
      Effect.promise(async () => {
        const body = `One.[^n] Then [@alpha].\n\n[^n]: [[${LIT}]] and [@alpha, p. 9].`;
        const { service, citationRequests, dispose } = await makeHarness({
          body,
          links: [link(LIT, body.indexOf("[["))],
          notes,
          settings: WIKILINK_CITATIONS,
        });
        const { formatted } = await readText(service);
        expect(citationRequests).toEqual([
          {
            citations: [
              `[@${LIT_KEY}]`,
              `[@${ALPHA_KEY}, p.\u00a09]`,
              `[@${ALPHA_KEY}]`,
            ],
          },
        ]);
        expect(formatted.get("[@alpha, p. 9]")?.[0]?.start).toBe(
          body.lastIndexOf("[@"),
        );
        await dispose();
      }),
  );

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

        expect(citationRequests).toEqual([{ citations: [`[@${LIT_KEY}, 4]`] }]);
        expect(
          firstText(
            formatted.get(
              citationKey({
                source: `[@${spelling}, 4]`,
                works: [LIT_KEY],
              }),
            ),
          ),
        ).toBe(`«[@${LIT_KEY}, 4]»`);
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
        { citations: [`[@${LIT_KEY}, 4; @${LIT_KEY}]`] },
      ]);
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
        {
          citations: [`[@${LIT_KEY}, 5]`, `[@${ALPHA_KEY}, p.\u00a06]`],
        },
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
  it("keeps formatted citations visible while the first list loads", async () => {
    const h = await makeHarness({ body: "[@alpha]" });
    try {
      const { service } = h;
      const before = await readText(service);
      const during = await service.bridge.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* service.holdList(NOTE.path);
            const held = yield* service.peek(NOTE.path);
            const ready = yield* service.read(NOTE.path);
            return { held, ready };
          }),
        ),
      );
      expect(during.held?.value.formatted).toEqual(before.formatted);
      expect(during.ready?.bibliography?.entries).toHaveLength(1);
    } finally {
      await h.dispose();
    }
  });

  it("keeps the current year letters when the list follows another open note", async () => {
    const secondNote = Object.assign(new TFile(), { path: "other.md" });
    const openDocuments = new OpenDocumentsStub();
    openDocuments.open(NOTE.path);
    openDocuments.open(secondNote.path);
    let letters = ["2020b", "2020a"];
    const h = await makeHarness({
      body: "[@alpha] and [@beta]",
      cited: [citation("alpha"), citation("beta", LIT_KEY)],
      secondNote,
      openDocuments,
      formatCitations: async () => letters.map(rendered),
    });
    try {
      const { service } = h;
      const years = (text: DocumentCitations | null | undefined) =>
        ["[@alpha]", "[@beta]"].map((key) =>
          firstText(text?.formatted.get(key)),
        );
      expect(years(await readText(service))).toEqual(letters);
      const moved = await service.bridge.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* service.holdList(NOTE.path);
            yield* service.read(NOTE.path);
            letters = ["2020a", "2020b"];
            h.indexChanged(NOTE.path);
            return yield* service.read(NOTE.path);
          }),
        ),
      );
      expect(years(moved)).toEqual(["2020a", "2020b"]);
      letters = ["2020b", "2020a"];
      const after = await service.bridge.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* service.holdList(secondNote.path);
            const second = yield* service.read(secondNote.path);
            expect(years(second)).toEqual(["2020b", "2020a"]);
            return yield* service.peek(NOTE.path);
          }),
        ),
      );
      expect(years(after?.value)).toEqual(["2020a", "2020b"]);
    } finally {
      await h.dispose();
    }
  });

  it.effect(
    "refreshes a cached list when the index resolves a citekey to another work",
    () =>
      Effect.promise(async () => {
        const body = "[@alpha]";
        const citations = [citation("alpha", ALPHA_KEY)];
        const h = await makeHarness({
          body,
          documentCitationSet: {
            occurrences: literalOccurrences(body),
            citations,
            errors: [],
          },
        });
        try {
          const read = async () => {
            const text = await h.service.bridge.runPromise(
              h.service.read(NOTE.path, { includeBibliography: true }),
            );
            return text?.bibliography?.entries.map(({ id }) => id);
          };
          expect(await read()).toEqual([ALPHA_KEY]);
          citations[0] = citation("alpha", LIT_KEY);
          h.indexChanged(NOTE.path);
          expect(await read()).toEqual([LIT_KEY]);
        } finally {
          await h.dispose();
        }
      }),
  );

  it.effect("shares the list when a superseded citation refresh fails", () =>
    Effect.promise(async () => {
      const refresh = Promise.withResolvers<readonly RenderedCitation[]>();
      let calls = 0;
      const h = await makeHarness({
        body: "[@alpha]",
        formatCitations: async () =>
          ++calls === 2 ? refresh.promise : [rendered("Alpha")],
      });
      try {
        const { service } = h;
        const read = (includeBibliography = false) =>
          service.bridge.runPromise(
            service.read(NOTE.path, { includeBibliography }),
          );
        const held = await read();
        h.rendersInvalidated();
        const text = read();
        await h.progress.until(() => calls === 2);
        const list = read(true);
        refresh.reject(new Error("Citation refresh failed"));
        const answer = await text;
        expect(answer).toBe(await list);
        expect(answer?.formatted).toEqual(held?.formatted);
        expect(answer?.bibliography?.entries.map(({ id }) => id)).toEqual([
          ALPHA_KEY,
        ]);
      } finally {
        await h.dispose();
      }
    }),
  );

  it.effect("keeps the list when an unfinished citation render completes", () =>
    Effect.promise(async () => {
      const first = Promise.withResolvers<readonly RenderedCitation[]>();
      let pending = true;
      const h = await makeHarness({
        body: "[@alpha]",
        formatCitations: async () =>
          pending ? first.promise : [rendered("Alpha")],
      });
      try {
        const { service } = h;
        const text = service.bridge.runPromise(service.read(NOTE.path));
        await h.progress.until(() => h.citationRequests.length === 1);
        pending = false;
        const list = () =>
          service.bridge.runPromise(
            service.read(NOTE.path, { includeBibliography: true }),
          );
        const references = await list();
        expect(references?.bibliography?.entries).toHaveLength(1);
        first.resolve([rendered("Superseded")]);
        expect(await text).toBe(references);
        expect(await list()).toBe(references);
        h.rendersInvalidated();
        expect(
          (await service.bridge.runPromise(service.read(NOTE.path)))
            ?.bibliography,
        ).toBeUndefined();
      } finally {
        await h.dispose();
      }
    }),
  );

  it.effect(
    "replaces a stale bibliography even when the in-text citation stays the same",
    () =>
      Effect.promise(async () => {
        let included = true;
        const h = await makeHarness({
          body: "[@alpha]",
          bibliography: (ids) => (included ? ids : []),
        });
        try {
          const read = () =>
            h.service.bridge.runPromise(
              h.service.read(NOTE.path, { includeBibliography: true }),
            );
          expect((await read())?.bibliography?.entries).toHaveLength(1);
          included = false;
          h.rendersInvalidated();
          expect((await read())?.bibliography?.entries).toEqual([]);
        } finally {
          await h.dispose();
        }
      }),
  );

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

    it("keeps an open document's text past the collection time", async () => {
      const h = await retained((docs) => docs.open(NOTE.path));

      vi.advanceTimersByTime(GC_MS * 2);

      expect(held(h)).toBeDefined();
      expect(
        h.service.bridge.runSync(h.service.peek(NOTE.path)),
      ).not.toBeNull();
      await h.dispose();
    });

    it("keeps the open note's list past collection without rendering again", async () => {
      const h = await retained((docs) => docs.open(NOTE.path));
      try {
        const { service } = h;
        await service.bridge.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              yield* service.holdList(NOTE.path);
              const before = yield* service.read(NOTE.path);
              expect(before?.bibliography?.entries).toHaveLength(1);
              const calls = h.citationRequests.length;
              vi.advanceTimersByTime(GC_MS * 2);
              const after = yield* service.peek(NOTE.path);
              expect(after?.value).toBe(before);
              yield* service.read(NOTE.path);
              expect(h.citationRequests).toHaveLength(calls);
            }),
          ),
        );
      } finally {
        await h.dispose();
      }
    });

    it("lets the text of a document never opened expire", async () => {
      const h = await retained(() => undefined);

      vi.advanceTimersByTime(GC_MS);

      expect(held(h)).toBeUndefined();
      await h.dispose();
    });

    it("lets the text expire once the last leaf showing it closes", async () => {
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
    });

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
        const { service, citationRequests, dispose } = await makeHarness({
          body: `Both ${CLUSTER}.`,
          cited: TWO_WORKS,
          formatCitations: (sources) => Promise.resolve(sources.map(noted)),
        });

        const { formatted, entrySerials } = await readText(service);

        expect(entrySerials).toBe(true);
        expect(firstSerials(formatted.get(CLUSTER))).toEqual([1, 2]);
        expect(citationRequests).toHaveLength(1);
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

  it.effect("keeps an in-text style's document off serials", () =>
    Effect.promise(async () => {
      const { service, citationRequests, dispose } = await makeHarness({
        body: `Both ${CLUSTER}.`,
        cited: TWO_WORKS,
      });

      const { formatted, entrySerials } = await readText(service);

      expect(entrySerials).toBe(false);
      expect(firstSerials(formatted.get(CLUSTER))).toEqual([]);
      expect(citationRequests).toHaveLength(1);
      await dispose();
    }),
  );
});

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
      cache,
      answer = (indexed) => indexed,
    }: {
      style?: (sources: readonly string[]) => RenderedCitation[];
      cache?: CitationTextDeps["bibliographyRender"];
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
        settings: { "citation.annotation-citations": true },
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
      bibliographyRender:
        cache ??
        ({
          read: ({ citations = [] }) =>
            Effect.sync(() => {
              const labels = citations.map(groupLabel);
              renders.push(labels);
              return {
                citations: style(labels),
                entries: [],
                hasEntryMarkers: false,
              };
            }),
          invalidated: Stream.empty,
        } satisfies CitationTextDeps["bibliographyRender"]),
    });
    const read = (includeBibliography = false) =>
      service.bridge.runPromise(
        service.read(h.draft.path, { includeBibliography }),
      );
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

  it.effect(
    "renumbers a footnote annotation when its reference moves past a citekey",
    () =>
      Effect.promise(async () => {
        const definition = `\n\n[^n]: [](${annotationUri})`;
        await using note = await openNote(
          `One.[^n] Then [@roe2025].${definition}`,
          { style: numericStyle },
        );
        expect(firstText(note.opened?.formatted.get("[@roe2025]"))).toBe("[2]");
        const moved = await note.edit(`One. Then [@roe2025].[^n]${definition}`);
        expect(firstText(moved?.formatted.get("[@roe2025]"))).toBe("[1]");
      }),
  );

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

  const renderOptions = {
    profile: { changes: Stream.empty },
    db: { events: Stream.empty },
    zoteroPref: { dataDir: "", moves: Stream.empty },
    settings: { current: Effect.succeed(defaults), changes: Stream.empty },
  };

  function orderFixture(queryClient: QueryClients["Service"]) {
    const orders: string[][] = [];
    const cache = bibliographyRenderFixture({
      ...renderOptions,
      queryClient,
      engine: {
        bibliography: () => Effect.succeed([]),
        citations: ({ citations, items }) => {
          const sources = citations.map(groupLabel);
          orders.push(sources);
          return Effect.succeed({
            citations: noteStyle(sources),
            entryOrder: items.map(({ id }) => id),
            entries: [],
          });
        },
      },
    });
    return { cache, orders };
  }

  it("keeps the order of unsaved works out of the shared render cache", async () => {
    await using queryClient = queryClientsFixture();
    await using cache = await orderFixture(queryClient).cache;
    await using note = await openNote("See [@doe2024].", { cache });
    const { service, h } = note;
    const keys = () =>
      queryClient.client
        .getQueryCache()
        .getAll()
        .map((query) => query.queryHash);
    const before = keys();
    const body = "See [@doe2024] and [@roe2025].";
    const preview = await service.bridge.runPromise(
      service.preview(h.draft, new ParsedNote(body, scanNote(body))),
    );
    expect(preview?.formatted.size).toBe(2);
    expect(keys()).toEqual(before);
    await note.edit(body);
    expect(keys().length).toBeGreaterThan(before.length);
  });

  it("uses the preview order on save even after a refresh of the old citation", async () => {
    await using queryClient = queryClientsFixture();
    const fixture = orderFixture(queryClient);
    await using cache = await fixture.cache;
    await using note = await openNote("See [@doe2024].", { cache });
    const { service, h } = note;
    const body = "See [@doe2024] and [@roe2025].";
    const preview = await service.bridge.runPromise(
      service.preview(h.draft, new ParsedNote(body, scanNote(body))),
    );
    expect(preview?.formatted.size).toBe(2);
    await note.edit("See [@doe2024, p. 4].");
    const saved = await note.edit(body);
    expect(saved?.formatted).toEqual(preview?.formatted);
    expect(fixture.orders.filter((order) => order.length === 2)).toHaveLength(
      1,
    );
  });

  it.effect(
    "uses one engine request for the preview and save with References open",
    () =>
      Effect.gen(function* () {
        let calls = 0;
        const engine = yield* makeInProcessCitationEngine({
          spawn: () =>
            spawnWithHandlers(
              layerCitationEngineHandlers(async (stream) => {
                const module = await loadCiteproc(stream);
                return {
                  ...module,
                  editSession(request) {
                    calls++;
                    return module.editSession(request);
                  },
                };
              }),
            ),
        });
        const cache = yield* Effect.acquireDisposable(
          Effect.promise(() =>
            bibliographyRenderFixture({ ...renderOptions, engine }),
          ),
        );
        const note = yield* Effect.acquireDisposable(
          Effect.promise(() => openNote("See [@doe2024, p. 96].", { cache })),
        );
        const { service, h } = note;
        const body = "See [@doe2024, p. 612].";
        yield* service.holdList(h.draft.path);
        yield* service.read(h.draft.path);
        const before = calls;
        const preview = yield* service.preview(
          h.draft,
          new ParsedNote(body, scanNote(body)),
        );
        expect(preview?.formatted.has("[@doe2024, p. 612]")).toBe(true);
        expect(calls - before).toBe(1);
        const saved = yield* Effect.promise(() => note.edit(body));
        expect(saved?.formatted).toEqual(preview?.formatted);
        expect(calls - before).toBe(1);
      }),
  );

  it.effect(
    "shifts citation positions in the cached document with references",
    () =>
      Effect.promise(async () => {
        const body = "See [@doe2024].";
        await using note = await openNote(body);
        const position = async () =>
          (await note.read(true))?.formatted.get("[@doe2024]")?.[0]?.start;
        expect(await position()).toBe(body.indexOf("["));
        const edited = `Introduction. ${body}`;
        await note.edit(edited);
        expect(await position()).toBe(edited.indexOf("["));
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

  it.effect.each([200])(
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
