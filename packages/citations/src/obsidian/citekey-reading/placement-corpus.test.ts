import type { PlacementElement } from "#__fixtures__/placement/corpus.ts";
import type { CitationGroup } from "#core/pandoc/citations.ts";
// @vitest-environment happy-dom
import { it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";
import type {
  MarkdownPostProcessor,
  MarkdownPostProcessorContext,
  MarkdownRenderChild,
} from "obsidian";
import { afterEach, describe, expect, vi } from "vitest";

vi.mock("@codemirror/language", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@codemirror/language")>();
  // Obsidian adds this property to the package.
  return { ...actual, tokenClassNodeProp: actual.foldNodeProp };
});

vi.mock("obsidian", async (importOriginal) => {
  const actual = await importOriginal<typeof import("obsidian")>();
  const { StateField } = await import("@codemirror/state");
  const field = <T>(value: T) =>
    StateField.define({ create: () => value, update: (held) => held });
  return {
    ...actual,
    editorInfoField: field({
      file: { path: "note.md" },
      app: { metadataCache: { getFirstLinkpathDest: () => null } },
    }),
    editorLivePreviewField: field(true),
  };
});

import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { layerMetadataCacheFrom } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { layerVaultFrom } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { queryClientsFixture } from "@zotlit/plugin-services/core/query-client/__fixtures__/query-client.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { lookupAnswerFor } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import {
  citedWorkSeed,
  inProcessReadsService,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { layerCitekeyReading } from "./service.ts";

import { CitationLookupStub } from "#__fixtures__/citation-index/citation-lookup.ts";
import {
  citation,
  citationTextFixture,
  rendered,
} from "#__fixtures__/citation-text.ts";
import { OpenDocumentsStub } from "#__fixtures__/citation-text/open-documents.ts";
import { readPlacementCorpus } from "#__fixtures__/placement/corpus.ts";
import { editorWidget } from "#__fixtures__/placement/editor.ts";
import {
  elementOf,
  labelled,
  labelSources,
  shown,
} from "#__fixtures__/placement/replay.ts";
import { profileReader } from "#__fixtures__/profiles.ts";
import { defaults, settingsFeed } from "#__fixtures__/settings.ts";
import { inProcessParseClient } from "#core/citation-parse/in-process.ts";
import { CitationLookup } from "#obsidian/citation-index/lookup-service.ts";
import { compareCitationOrder } from "#obsidian/citation-index/scan.ts";
import { readReferenceSources } from "#obsidian/citation-index/sources.ts";
import { CitationParse } from "#obsidian/citation-parse/service.ts";
import { CitationPopover } from "#obsidian/citation-popover/service.ts";
import { CitationText } from "#obsidian/citation-text/service.ts";
import { CitekeyEditor } from "#obsidian/citekey-editor/service.ts";
import {
  scanForRendering,
  scanNote,
} from "#worker/citation-index/scan-note.ts";

const PATH = "note.md";
const WORKS = {
  wittNebulinRegulatesThin2006: "WITT2345",
  "wallgren-petterssonDistalMyopathyCaused2007": "WALL2345",
};

/** ZotLit's post-processor for one note, where the formatted text of each citation is its label in the corpus. */
const openNote = Effect.fnUntraced(function* (
  note: string,
  labels: readonly string[],
) {
  const cited = Object.entries(WORKS).map(([citekey, key]) =>
    citation(citekey, key),
  );
  const occurrences = scanNote(note).citekeys;
  const lookup = lookupAnswerFor(Object.keys(WORKS), {}, "");
  const vault = new MemoryVault();
  const metadata = new MemoryMetadataCache();
  vault.add(PATH, note);
  metadata.setCache(PATH, { frontmatter: {} });
  const citationLookup = new CitationLookupStub(() => lookup);
  const reads = yield* Effect.acquireDisposable(
    Effect.sync(() =>
      inProcessReadsService(
        memoryOpener(() => citedWorkSeed(Object.values(WORKS))).open,
      ),
    ),
  );
  const queryClient = yield* Effect.acquireDisposable(
    Effect.sync(() => queryClientsFixture()),
  );
  const fixture = yield* Effect.acquireDisposable(
    Effect.sync(() =>
      citationTextFixture({
        openDocuments: new OpenDocumentsStub(),
        citationLookup,
        profile: profileReader(defaults, metadata),
        host: { vault, metadataCache: metadata },
        citationIndex: {
          getCitationDocument: () =>
            Effect.promise(async () => ({
              source: note,
              ...scanForRendering(note),
              anchors: "",
              set: {
                occurrences,
                citations: cited,
                errors: [],
                lookup,
                ...(await reads.runtime.runPromise(
                  ZoteroReads.use((db) => readReferenceSources(db, cited)),
                )),
                syntaxes: {
                  citekey: "included" as const,
                  wikilink: "excluded" as const,
                  annotation: "included" as const,
                },
                omittedSyntaxes: [],
                coverage: "complete" as const,
              },
            })),
          events: Stream.empty,
        },
        noteIndex: { changes: Stream.empty, whenIndexed: Effect.void },
        bibliographyRender: {
          state: Effect.succeed({
            vaultPresentation: { styleId: null, locale: null },
            missingStyle: null,
          }),
          readCitations: (groups: readonly CitationGroup[]) =>
            Effect.sync(() => {
              expect(groups).toHaveLength(labels.length);
              return labels.map(rendered);
            }),
          readBibliography: () =>
            Effect.succeed({ entries: [], hasEntryMarkers: false }),
          events: Stream.empty,
        },
        queryClient,
      }),
    ),
  );
  const text = fixture.runtime.runSync(CitationText);
  const citations = (yield* text
    .read(PATH)
    .pipe(cannotFail("The labels need no formatting")))!;

  let process: MarkdownPostProcessor | undefined;
  const host = testPluginHost({
    registerMarkdownPostProcessor: (postProcessor) => {
      process = postProcessor;
      return postProcessor;
    },
  });
  yield* Layer.build(
    layerCitekeyReading.pipe(
      Layer.provide(
        Layer.mergeAll(
          host.layer,
          Layer.mock(CitationParse, inProcessParseClient),
          layerVaultFrom(vault),
          layerMetadataCacheFrom(metadata),
          layerWorkspaceFrom(new MemoryWorkspace()),
          Layer.succeed(CitationText, text),
          Layer.mock(CitationLookup, {
            observe: (changed) => citationLookup.observe(changed),
          }),
          Layer.mock(CitekeyEditor, {}),
          Layer.succeed(CitationPopover, Option.none()),
          settingsFeed({}).layer,
        ),
      ),
    ),
  );
  const place = (el: HTMLElement, section: PlacementElement["section"]) =>
    Effect.promise(async () => {
      await process!(
        el,
        stubService<MarkdownPostProcessorContext>(
          "MarkdownPostProcessorContext",
          {
            sourcePath: PATH,
            getSectionInfo: () =>
              section && {
                text: note,
                lineStart: section[0],
                lineEnd: section[1],
              },
            addChild: (child: MarkdownRenderChild) => child.load(),
          },
        ),
      );
    });
  return { place, citations };
});

afterEach(() => {
  document.body.replaceChildren();
});

describe.each(readPlacementCorpus().cases)(
  "$kind in $container",
  ({ note, citations, elements }) => {
    const scanned = scanNote(note);
    const occurrences = new Map(
      scanned.citekeys.map((occurrence) => [
        occurrence.position.start.offset,
        occurrence,
      ]),
    );
    const labels = labelled(
      citations,
      scanned.citations
        .filter(({ keys }) => keys.some(({ citekey }) => citekey in WORKS))
        .toSorted((a, b) =>
          compareCitationOrder(
            occurrences.get(a.keys[0]!.start)!,
            occurrences.get(b.keys[0]!.start)!,
          ),
        ),
    );
    it.effect.each(
      elements
        .filter(({ surfaces }) => !surfaces.includes("workbench"))
        .map((element) => ({
          ...element,
          name: `${element.surfaces.join(" and ")}${element.section ? ` at line ${element.section[0] + 1}` : ""}${element.range ? ` at ${element.range[0]}` : ""}`,
        })),
    )("$name", ({ html, parents, section, range, surfaces, expected }) =>
      Effect.gen(function* () {
        const opened = yield* openNote(note, labels);
        const el = range
          ? yield* editorWidget(note, { html, range }, opened.citations)
          : elementOf(html, parents);
        if (!range) yield* opened.place(el, section);

        // Obsidian names no place in the note for a callout or table of Live Preview, so equal citations stand for each other there.
        const result = shown(
          el,
          expected,
          surfaces.includes("live") ? labelSources(note, citations) : undefined,
        );
        expect(result.actual).toEqual(result.expected);
      }),
    );
  },
);
