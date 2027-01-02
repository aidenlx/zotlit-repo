import type { RenderedCitation } from "#core/pandoc/rendered.ts";
// @vitest-environment happy-dom
import type {
  Citation,
  CitationIndexEvent,
} from "#obsidian/citation-index/service.ts";
import type { CitationTextEvent } from "#obsidian/citation-text/service.ts";
import { Decoration, EditorView } from "@codemirror/view";
import { it } from "@effect/vitest";
import { Effect, Exit, Fiber, Layer, Option, Scope, Stream } from "effect";
import type {
  MarkdownPostProcessor,
  MarkdownPostProcessorContext,
  MarkdownRenderChild,
  WorkspaceLeaf,
} from "obsidian";
import { MarkdownView } from "obsidian";
import { describe, expect, vi } from "vitest";

import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { layerMetadataCacheFrom } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { layerVaultFrom } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import { vaultError } from "@zotlit/plugin-kernel/vault-errors.ts";
import { queryClientsFixture } from "@zotlit/plugin-services/core/query-client/__fixtures__/query-client.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import type { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { lookupAnswerFor } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import {
  citedWorkSeed,
  inProcessReadsService,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { CitationLookupAnswer } from "@zotlit/zotero-reads/contract/citation-lookup.ts";

import { renderedSection } from "./render.ts";
import { layerCitekeyReading } from "./service.ts";

import { groupLabel } from "#__fixtures__/citation-groups.ts";
import { CitationLookupStub } from "#__fixtures__/citation-index/citation-lookup.ts";
import {
  ALPHA_KEY,
  citation,
  literalOccurrences,
  occurrences,
  rendered,
} from "#__fixtures__/citation-text.ts";
import { citationTextFixture } from "#__fixtures__/citation-text.ts";
import { OpenDocumentsStub } from "#__fixtures__/citation-text/open-documents.ts";
import { recordInlineRenders } from "#__fixtures__/citation-text/rendering.ts";
import { HtmlWidget } from "#__fixtures__/html-widget.ts";
import { renderFailure } from "#__fixtures__/pandoc/render-cache.ts";
import { profileReader } from "#__fixtures__/profiles.ts";
import { settingsFeed } from "#__fixtures__/settings.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { inProcessParseClient } from "#core/citation-parse/in-process.ts";
import { CitationLookup } from "#obsidian/citation-index/lookup-service.ts";
import { readReferenceSources } from "#obsidian/citation-index/sources.ts";
import { CitationParse } from "#obsidian/citation-parse/service.ts";
import { CitationPopover } from "#obsidian/citation-popover/service.ts";
import { readingSource } from "#obsidian/citation-text/reading-source.ts";
import { CitationText } from "#obsidian/citation-text/service.ts";
import { editorPreview } from "#obsidian/citekey-editor/preview.ts";
import { CitekeyEditor } from "#obsidian/citekey-editor/service.ts";
import {
  scanElement,
  scanForRendering,
  scanNote,
} from "#worker/citation-index/scan-note.ts";

interface ReadingFakes {
  workspace: MemoryWorkspace;
  vault?: MemoryVault;
  citationText: Layer.Layer<CitationText>;
  citationLookup?: Layer.PartialEffectful<CitationLookup["Service"]>;
  settings: Layer.Layer<PluginSettings>;
}

const openReading = Effect.fnUntraced(function* ({
  workspace,
  vault = new MemoryVault(),
  ...fakes
}: ReadingFakes) {
  let process: MarkdownPostProcessor | undefined;
  const host = testPluginHost({
    registerMarkdownPostProcessor: (postProcessor) => {
      process = postProcessor;
      return postProcessor;
    },
  });
  const scopeResult = yield* Scope.Scope;
  const scope = yield* Scope.fork(scopeResult);
  yield* Layer.buildWithScope(
    layerCitekeyReading.pipe(
      Layer.provide(
        Layer.mergeAll(
          host.layer,
          Layer.mock(CitationParse, {
            parseElements: inProcessParseClient.parseElements,
            parse: (request) =>
              Effect.succeed({ ...request, record: scanNote(request.text) }),
          }),
          layerVaultFrom(vault),
          layerMetadataCacheFrom(new MemoryMetadataCache()),
          layerWorkspaceFrom(workspace),
          fakes.citationText,
          Layer.mock(CitationLookup, fakes.citationLookup ?? {}),
          Layer.mock(CitekeyEditor, {}),
          Layer.succeed(CitationPopover, Option.none()),
          fakes.settings,
        ),
      ),
    ),
    scope,
  );
  const postProcessor = process!;
  return {
    postProcessor,
    process: (el: HTMLElement, ctx: MarkdownPostProcessorContext) =>
      Effect.promise(async () => {
        await postProcessor(el, ctx);
      }),
    unload: Scope.close(scope, Exit.void),
  };
});

function section(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  return root;
}

function readingView(
  containerEl: HTMLElement,
  rerender: (scroll: boolean) => void,
): MarkdownView {
  return Object.assign(
    new MarkdownView(stubService<WorkspaceLeaf>("WorkspaceLeaf", {})),
    { containerEl, previewMode: { rerender } },
  );
}

const makeHarness = Effect.fnUntraced(function* ({
  body,
  cited = [citation("alpha", ALPHA_KEY)],
  formats = true,
  formatCitations,
  renderText = (source) => `«${source}»`,
  overrides = {},
  frontmatter = {},
  ambiguousKeys = [],
  resolutionPending = false,
  previous,
  beforeRead = Effect.void,
}: {
  body: string;
  previous?: string | null;
  beforeRead?: Effect.Effect<void>;
  cited?: Citation[];
  ambiguousKeys?: readonly string[];
  resolutionPending?: boolean;
  formats?: boolean;
  formatCitations?: (
    citations: readonly string[],
  ) => Promise<readonly RenderedCitation[] | null>;
  renderText?: (source: string, index: number) => string;
  overrides?: Partial<Settings>;
  frontmatter?: Record<string, unknown>;
}) {
  const renders = yield* Effect.acquireDisposable(
    Effect.sync(recordInlineRenders),
  );
  const citationRequests: { citations: readonly string[] }[] = [];
  const switchRequests: string[] = [];
  const occurrences = literalOccurrences(body);
  let rerenders = 0;
  let render = renderText;
  let formatting = formats;
  const children: MarkdownRenderChild[] = [];
  let ambiguous = ambiguousKeys;
  let resolutionReady = !resolutionPending;
  const answer = (requested: readonly string[]): CitationLookupAnswer =>
    lookupAnswerFor(
      requested,
      Object.fromEntries(
        ambiguous.map((citekey) => [
          citekey,
          { kind: "ambiguous" as const, candidates: [] },
        ]),
      ),
      JSON.stringify(ambiguous),
    );

  const citationLookup = new CitationLookupStub(({ citekeys = [] }) =>
    resolutionReady ? answer(citekeys) : null,
  );
  const vault = new MemoryVault();
  const metadata = new MemoryMetadataCache();
  const indexEvents = testEvent<CitationIndexEvent>();
  for (const path of ["note.md", "other.md"]) {
    vault.add(path, body);
    metadata.setCache(path, { frontmatter });
  }
  const workspace = new MemoryWorkspace();
  workspace.on("zotlit:switch-profile", (request) => {
    switchRequests.push((request as { path: string }).path);
  });

  const reads = yield* Effect.acquireDisposable(
    Effect.sync(() =>
      inProcessReadsService(
        memoryOpener(() => citedWorkSeed([ALPHA_KEY])).open,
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
            Effect.tryPromise({
              try: async () => ({
                source: body,
                ...scanForRendering(body),
                anchors: "",
                set: {
                  occurrences,
                  citations: cited,
                  errors: [],
                  lookup: answer(occurrences.map((o) => o.raw)),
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
              }),
              catch: vaultError("cachedRead", "note.md"),
            }),
          events: indexEvents.stream,
        },
        noteIndex: {
          changes: Stream.empty,
          whenIndexed: Effect.void,
        },
        bibliographyRender: {
          read: ({ citations: groups = [] }) =>
            Effect.tryPromise({
              try: async () => {
                const citations = groups.map(groupLabel);
                citationRequests.push({ citations });
                const formatted = formatCitations
                  ? await formatCitations(citations)
                  : formatting
                    ? citations.map((source, index) =>
                        rendered(render(source, index)),
                      )
                    : null;
                return (
                  formatted && {
                    citations: formatted,
                    entries: [],
                    hasEntryMarkers: false,
                  }
                );
              },
              catch: renderFailure,
            }),
          invalidated: Stream.empty,
        },
        queryClient,
      }),
    ),
  );
  const text = fixture.runtime.runSync(CitationText);
  if (!formatCitations)
    yield* text
      .read("note.md")
      .pipe(cannotFail("The default citation formatting cannot fail"));

  let available = previous === undefined;
  const old = previous == null ? null : scanForRendering(previous);
  const placement = old && readingSource(previous!, old.citations, old.escapes);
  const delayed: CitationText["Service"] = {
    ...text,
    peek: (path) =>
      Effect.map(text.peek(path), (held) => {
        if (available) return held;
        if (!held || !placement) return null;
        return {
          ...held,
          status: "revalidating" as const,
          value: { ...held.value, placement },
        };
      }),
    read: (path) =>
      Effect.gen(function* () {
        yield* beforeRead;
        const result = yield* text.read(path);
        available = true;
        return result;
      }),
  };
  const reading = yield* openReading({
    workspace,
    vault,
    citationText: Layer.succeed(
      CitationText,
      previous === undefined ? text : delayed,
    ),
    citationLookup: {
      observe: (changed) => citationLookup.observe(changed),
    },
    settings: settingsFeed(overrides).layer,
  });

  const sectionCtx = (
    lines: { from: number; to: number } | null,
  ): MarkdownPostProcessorContext =>
    stubService<MarkdownPostProcessorContext>("MarkdownPostProcessorContext", {
      sourcePath: "note.md",
      getSectionInfo: () =>
        lines && { text: body, lineStart: lines.from, lineEnd: lines.to },
      addChild: (child: MarkdownRenderChild) => {
        children.push(child);
        child.load();
      },
    });
  const ctx = sectionCtx({ from: 0, to: body.split("\n").length - 1 });

  const nextEvent = (matches: (event: CitationTextEvent) => boolean) =>
    Stream.runHead(Stream.filter(text.events, (event) => matches(event))).pipe(
      Effect.forkScoped({ startImmediately: true }),
      Effect.map((fiber) => Fiber.join(fiber)),
    );

  return {
    renders,
    postProcessor: reading.postProcessor,
    process: reading.process,
    sectionCtx,
    ctx,
    viewedCtx: (el: HTMLElement): MarkdownPostProcessorContext => {
      workspace.openLeaf(
        "markdown",
        readingView(el, () => {
          rerenders += 1;
        }),
      );
      return ctx;
    },
    citationRequests,
    rerenders: () => rerenders,
    renderAs: (renderText: (source: string, index: number) => string) => {
      render = renderText;
    },
    stopFormatting: () => {
      formatting = false;
    },
    startFormatting: () => {
      formatting = true;
    },
    changeFile: (path: string, nextFrontmatter = frontmatter) => {
      metadata.change(vault.getFileByPath(path)!, {
        frontmatter: nextFrontmatter,
      });
      indexEvents.emit({ type: "changed", path });
    },
    rebuildResolution: (keys: readonly string[]) => {
      ambiguous = keys;
      resolutionReady = true;
      citationLookup.refresh();
    },
    unloadSections: () => {
      for (const child of children.splice(0)) child.unload();
    },
    activeLookups: () => citationLookup.activeObservations,
    switchRequests,
    read: (path: string) =>
      text
        .read(path)
        .pipe(
          cannotFail(
            "Each test reads a note while its citation formatting succeeds",
          ),
        ),
    settles: (path: string) =>
      nextEvent((event) => event.type === "settled" && event.path === path),
    changes: (path: string) =>
      nextEvent((event) => event.type === "changed" && event.path === path),
    unload: reading.unload,
  };
});

function liveBlock(markdown: string, html: string) {
  const widget = new HtmlWidget(html, true);
  const root = widget.toDOM();
  root.classList.add(
    "cm-embed-block",
    root.querySelector("table") ? "cm-table-widget" : "cm-callout",
  );
  const prefix = "Results.\n\n";
  const doc = prefix + markdown;
  const view = new EditorView({
    doc,
    extensions: [
      editorPreview,
      EditorView.decorations.of(
        Decoration.set(
          Decoration.replace({ widget, block: true }).range(
            prefix.length,
            doc.length,
          ),
        ),
      ),
    ],
  });
  return {
    root,
    preview: view.plugin(editorPreview)!,
    [Symbol.dispose]: () => view.destroy(),
  };
}

function pendingRender() {
  let settle: ((value: readonly RenderedCitation[]) => void) | undefined;
  const pending = new Promise<readonly RenderedCitation[]>((resolve) => {
    settle = resolve;
  });
  return {
    pending,
    settle: (value: readonly RenderedCitation[]) => settle!(value),
  };
}

describe("CitekeyReading", () => {
  const callout = String.raw`> [!note] T
> about \$5 [@alpha, p. 101] to 6\$ @alpha [p. 102]
> write \@alpha here`;
  const calloutElement = () =>
    section(
      '<div class="callout"><div>T</div><p>about $5 [@alpha, p. 101] to 6$ @alpha [p. 102]</p><p>write @alpha here</p></div>',
    );

  for (const previous of [null, "> [!note] T\n> before [@alpha]"]) {
    it.effect(
      previous === null
        ? "waits for escapes on first opening a callout"
        : "waits for escapes in an edited callout",
      () =>
        Effect.gen(function* () {
          const scan = Promise.withResolvers<void>();
          const h = yield* makeHarness({
            body: callout,
            previous,
            beforeRead: Effect.promise(() => scan.promise),
          });
          const el = calloutElement();
          const pending = h.postProcessor(el, h.sectionCtx(null));
          scan.resolve();
          yield* Effect.promise(async () => {
            await pending;
          });
          expect(h.renders.in(el)).toHaveLength(2);
          expect(
            el.querySelector(`p:last-child .${themeHook.citation}`),
          ).toBeNull();
        }),
    );
  }

  it.effect("places an unchanged callout while the note is being scanned", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        body: callout,
        previous: `${callout}\n\nOld paragraph`,
        beforeRead: Effect.never,
      });
      const el = calloutElement();
      yield* h.process(el, h.sectionCtx(null));
      expect(h.renders.in(el)).toHaveLength(2);
    }),
  );

  it.effect("places a rebuilt citation even if refreshing the scan fails", () =>
    Effect.gen(function* () {
      const failed = vi.fn(() => {
        throw new Error("scan failed");
      });
      const h = yield* makeHarness({
        body: "> Later [@alpha]",
        previous: "> Before [@alpha]",
        beforeRead: Effect.sync(failed),
      });
      const el = section("<p>Later [@alpha]</p>");
      yield* h.process(el, h.sectionCtx(null));
      expect(failed).toHaveBeenCalledOnce();
      expect(h.renders.in(el)).toHaveLength(1);
    }),
  );

  it.effect("formats a section before Obsidian attaches it", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ body: "Later [@alpha]" });
      const el = section("<p>Later [@alpha]</p>");
      el.remove();
      yield* h.process(el, h.ctx);
      expect(h.renders.in(el)).toEqual([rendered(`«[@${ALPHA_KEY}]»`).content]);
    }),
  );

  it.effect("formats a plain paragraph before the post-processor returns", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ body: "Later [@alpha]" });
      const el = section("<p>Later [@alpha]</p>");
      const result = h.postProcessor(el, h.ctx);
      expect(h.renders.in(el)).toEqual([rendered(`«[@${ALPHA_KEY}]»`).content]);
      expect(result).toBeUndefined();
    }),
  );

  it.effect(
    "places saved and previewed citations in the current editor's table and callout",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          body: "| A | B | C |\n|---|---|---|\n| Draft [@alpha, p. 4 | c [@alpha] | x |",
        });
        const inserted = "[@alpha, p. 76]";
        const editor = () => {
          const block = liveBlock(
            `| A | B | C |\n|---|---|---|\n| Draft [@alpha, p. 4 | c [@alpha] | Literal \\[ @alpha and ${inserted} |`,
            `<table><tr><th>A</th><th>B</th><th>C</th></tr><tr><td>Draft [@alpha, p. 4</td><td>c [@alpha]</td><td>Literal [ @alpha and ${inserted}</td></tr></table>`,
          );
          return { ...block, cells: block.root.querySelectorAll("td") };
        };
        using first = editor();
        using second = editor();
        using note = liveBlock(
          "> [!note] T\n> Draft [@alpha\n>\n> As @alpha observed.",
          "<div class='callout'><div>T</div><p>Draft [@alpha</p><p>As @alpha observed.</p></div>",
        );
        for (const el of [...first.cells, ...second.cells, note.root])
          yield* h.process(el, h.sectionCtx(null));
        expect(h.renders.in(first.cells[0]!)).toEqual([]);
        expect(h.renders.in(first.cells[1]!)).toEqual([
          rendered(`«[@${ALPHA_KEY}]»`).content,
        ]);
        const saved = yield* h.read("note.md");
        const page = rendered("Alpha (2024, 76)");
        const author = rendered("Alpha (2024)");
        const answer = {
          ...saved!,
          formatted: new Map(saved!.formatted)
            .set(inserted, occurrences(page))
            .set("@alpha", occurrences(author)),
        };
        first.preview.set(answer);
        note.preview.set(answer);
        const [draft, next] = note.root.querySelectorAll("p");
        expect({
          escapedCell: h.renders.in(first.cells[2]!),
          otherEditor: h.renders.in(second.cells[2]!),
          calloutDraft: h.renders.in(draft!),
          calloutNext: h.renders.in(next!),
        }).toEqual({
          escapedCell: [author.content, page.content],
          otherEditor: [rendered(`«[@${ALPHA_KEY}]»`).content],
          calloutDraft: [],
          calloutNext: [author.content],
        });
        h.unloadSections();
        expect(first.preview.blocks.size).toBe(0);
        expect(note.preview.blocks.size).toBe(0);
      }),
  );

  it.effect("drops a section unloaded while parsing", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ body: "Later [@alpha]" });
      const el = section("<p>Later [@alpha]</p>");
      const pending = h.postProcessor(el, h.sectionCtx(null));
      h.unloadSections();
      yield* Effect.promise(async () => {
        await pending;
      });
      expect(h.activeLookups()).toBe(0);
      expect(h.renders.in(el)).toEqual([]);
    }),
  );

  for (const [surface, body, html] of [
    [
      "Live Preview callout",
      "> [!note] T [@alpha]",
      '<div class="callout">T [@alpha]</div>',
    ],
    ["embed", "Text [@alpha]", "<p>Text [@alpha]</p>"],
    [
      "footnote",
      "Foot[^1]\n\n[^1]: Note [@alpha]",
      '<section class="footnotes"><ol><li>Note [@alpha]</li></ol></section>',
    ],
  ] as const) {
    it.effect(
      `formats citations in the ${surface} outside the reported section`,
      () =>
        Effect.gen(function* () {
          const h = yield* makeHarness({ body });
          const el = section(html);
          if (surface === "embed")
            section(
              '<div class="internal-embed"></div>',
            ).firstElementChild!.append(el);
          yield* h.process(
            el,
            surface === "embed"
              ? h.ctx
              : h.sectionCtx(
                  surface === "footnote" ? { from: 0, to: 0 } : null,
                ),
          );
          expect(h.renders.in(el)).toEqual([
            rendered(`«[@${ALPHA_KEY}]»`).content,
          ]);
        }),
    );
  }

  for (const embedded of [false, true]) {
    it.effect(
      `formats footnotes in reference order after a repeated body citation (embedded: ${embedded})`,
      () =>
        Effect.gen(function* () {
          const body =
            "Body [@alpha].\n\nFoot[^1] then ^[Inline [@alpha]].\n\n[^1]: Note body [@alpha, p. 9].";
          const h = yield* makeHarness({
            body,
            renderText: (_, index) => `occurrence ${index}`,
          });
          const el = section(`<section class="footnotes"><hr><ol>
          <li data-footnote-id="fn-1"><p>Note body [@alpha, p. 9].<a class="footnote-backref">↩︎</a></p></li>
          <li data-footnote-id="fn-2"><p>Inline [@alpha]<a class="footnote-backref">↩︎</a></p></li>
        </ol></section>`);
          if (embedded)
            section(
              '<div class="internal-embed"></div>',
            ).firstElementChild!.append(el);
          const end = body.split("\n").length;
          yield* h.process(el, h.sectionCtx({ from: end, to: end }));
          const [definition, inline] = el.querySelectorAll("li");
          expect(h.renders.in(definition!)).toEqual([
            rendered("occurrence 1").content,
          ]);
          expect(h.renders.in(inline!)).toEqual([
            rendered("occurrence 2").content,
          ]);
        }),
    );
  }

  for (const [name, html] of [
    [
      "callout",
      '<div class="callout">First [@alpha] then [@alpha, p. 2]</div>',
    ],
    [
      "cell",
      "<table><tr><td>First [@alpha] then [@alpha, p. 2]</td></tr></table>",
    ],
    ["embed", "<p>First [@alpha] then [@alpha, p. 2]</p>"],
  ] as const) {
    it.effect(
      `uses the ${name}'s own order when the later citation occurs earlier in prose`,
      () =>
        Effect.gen(function* () {
          const h = yield* makeHarness({
            body: "Earlier [@alpha, p. 2].\n\nFirst [@alpha] then [@alpha, p. 2]",
          });
          const el = section(html);
          if (name === "embed")
            section(
              '<div class="internal-embed"></div>',
            ).firstElementChild!.append(el);
          yield* h.process(el, h.sectionCtx(null));
          expect(h.renders.in(el)).toHaveLength(2);
        }),
    );
  }
  it.effect("keeps the bracketed form of a callout after a bare key", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        body: "Then @alpha says.\n\n> [!note] Callout [@alpha]",
        renderText: (_, i) => String(i),
      });
      const el = section('<div class="callout">Callout [@alpha]</div>');
      yield* h.process(el, h.sectionCtx(null));
      expect(h.renders.in(el)).toEqual([rendered("1").content]);
    }),
  );
  it.effect(
    "places a definition independently of an escape in earlier body code",
    () =>
      Effect.gen(function* () {
        const body =
          "Write `\\@alpha` and [@alpha]. Foot[^1].\n\n[^1]: Then @alpha.";
        const h = yield* makeHarness({ body, renderText: (_, i) => String(i) });
        const el = section(
          '<section class="footnotes"><ol><li>Then @alpha.</li></ol></section>',
        );
        yield* h.process(el, h.sectionCtx(null));
        expect(h.renders.in(el)).toEqual([rendered("1").content]);
      }),
  );
  it.effect(
    "uses each occurrence of equal citations in a rebuilt element",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          body: "First [@alpha].\n\nSecond [@alpha].",
          renderText: (_, i) => String(i),
        });
        const el = section("<p>First [@alpha].</p><p>Second [@alpha].</p>");
        yield* h.process(el, h.sectionCtx(null));
        expect(h.renders.in(el.lastElementChild!)).toEqual([
          rendered("1").content,
        ]);
      }),
  );
  it.effect("places the PDF body and its appended footnotes separately", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        body: "First [@alpha]. Foot[^1] then [@alpha, p. 2].\n\n[^1]: Again [@alpha].",
      });
      const el = section(
        '<p>First [@alpha]. Foot<sup class="footnote-ref">1</sup> then [@alpha, p. 2].</p><section class="footnotes"><ol><li>Again [@alpha].</li></ol></section>',
      );
      yield* h.process(el, h.sectionCtx(null));
      expect(h.renders.in(el.querySelector("p")!)).toHaveLength(2);
      expect(h.renders.in(el.querySelector("li")!)).toHaveLength(1);
    }),
  );
  for (const [name, source, html] of [
    ["code", "`\\@alpha`", "<code>\\@alpha</code>"],
    ["comment", "%% \\@alpha %%", ""],
  ] as const)
    it.effect(`ignores an escape in ${name} before the real key`, () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ body: `${source} then @alpha` });
        const el = section(`<p>${html} then @alpha</p>`);
        yield* h.process(el, h.ctx);
        expect(h.renders.in(el)).toHaveLength(1);
      }),
    );

  it.effect("puts the engine's formatted citation in the source's place", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        body: "Blah [see @alpha, p. 3] blah.",
      });
      const el = section("<p>Blah [see @alpha, p. 3] blah.</p>");

      yield* h.process(el, h.ctx);

      expect(h.renders.in(el)).toEqual([
        rendered(`«[@${ALPHA_KEY}, p.\u00a03]»`).content,
      ]);
      expect(el.querySelector(`span.${themeHook.citation}`)).not.toBeNull();
    }),
  );

  it.effect(
    "formats a citation with markup in its brackets, and shows its nodes until then",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          body: "Blah [*see* @alpha, p. 3] blah.",
          formats: false,
        });
        const el = section("<p>Blah [<em>see</em> @alpha, p. 3] blah.</p>");
        const emphasis = el.querySelector("em")!;
        yield* h.process(el, h.ctx);
        expect(emphasis.closest(`.${themeHook.citation}`)).not.toBeNull();

        h.startFormatting();
        const formatted = yield* h.settles("note.md");
        h.changeFile("note.md");
        yield* formatted;
        expect(h.renders.in(el)).toEqual([
          rendered(`«[@${ALPHA_KEY}, p.\u00a03]»`).content,
        ]);
        expect(emphasis.isConnected).toBe(false);
      }),
  );

  it.effect("puts one citation in the place of the source and its markup", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        body: "Blah [*see* [[Note|shown]] and ==this== @alpha] blah.",
      });
      const el = section(
        '<p>Blah [<em>see</em> <a class="internal-link" data-href="Note" aria-label="Note">shown</a> and <mark data-highlight="">this</mark> @alpha] blah.</p>',
      );

      yield* h.process(el, h.ctx);

      const formatted = `«[@${ALPHA_KEY}]»`;
      expect(h.renders.in(el)).toEqual([rendered(formatted).content]);
      expect([...el.querySelector("p")!.children]).toEqual([
        el.querySelector(`.${themeHook.citation}`),
      ]);
    }),
  );

  const IBID = (source: string, index: number): string =>
    index === 0 ? `«${source}»` : "ibid";

  it.effect(
    "shows each occurrence the text rendered for its own place in the document",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          body: "One [@alpha].\n\nTwo [@alpha].",
          renderText: IBID,
        });
        const first = section("<p>One [@alpha].</p>");
        const second = section("<p>Two [@alpha].</p>");

        yield* h.process(first, h.sectionCtx({ from: 0, to: 0 }));
        yield* h.process(second, h.sectionCtx({ from: 2, to: 2 }));

        expect(h.renders.in(first)).toEqual([
          rendered(`«[@${ALPHA_KEY}]»`).content,
        ]);
        expect(h.renders.in(second)).toEqual([rendered("ibid").content]);
      }),
  );

  it.effect(
    "names an unavailable Imported Note Profile on its raw citation",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({
          body: "Cited @alpha.",
          frontmatter: {
            "zotero-note-key": "1/NOTE1234",
            "zotlit-profile": "deleted-profile",
          },
        });
        const el = section("<p>Cited @alpha.</p>");

        yield* h.process(el, h.ctx);

        const citation = el.querySelector<HTMLElement>(
          '[data-citation-presentation-error="profile"]',
        );
        expect(citation).not.toBeNull();
        expect(citation?.getAttribute("aria-label")).toContain(
          "deleted-profile",
        );
        const recovery = el.querySelector<HTMLButtonElement>(
          "[data-profile-recovery]",
        );
        recovery?.click();
        expect(h.switchRequests).toEqual(["note.md"]);
        expect(citation?.title).toBe("");
      }),
  );

  it.effect("keeps source when no engine formats the citation", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        body: "Blah [see @alpha, p. 3] blah.",
        formats: false,
      });
      const el = section("<p>Blah [see @alpha, p. 3] blah.</p>");

      yield* h.process(el, h.ctx);

      expect(h.renders.in(el)).toEqual([]);
      const source = "Blah [see @alpha, p. 3] blah.";
      expect(
        renderedSection(el, source)
          .place(scanElement(renderedSection(el, source).input))
          .map((found) => found.source),
      ).toEqual(["[see @alpha, p. 3]"]);
    }),
  );

  it.effect("leaves the reading view alone while the treatment is off", () =>
    Effect.gen(function* () {
      for (const overrides of [
        {
          "citation.show-formatted": false,
          "citation.open-as-links": false,
        },
        { "citation.pandoc-citations": false },
      ]) {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const h = yield* makeHarness({
              body: "Blah [@alpha].",
              overrides,
            });
            const el = section("<p>Blah [@alpha].</p>");

            yield* h.process(el, h.ctx);

            expect(h.renders.in(el)).toEqual([]);
            expect(el.querySelector(`.${themeHook.citationKey}`)).toBeNull();
          }),
        );
      }
    }),
  );
});

describe("CitekeyReading refresh", () => {
  it.effect(
    "refreshes a rendered citation in place when its document's text changes",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ body: "Blah [@alpha]." });
        const el = section("<p>Blah [@alpha].</p>");
        yield* h.process(el, h.viewedCtx(el));
        const block = el.firstElementChild;
        expect(h.renders.in(el)).toEqual([
          rendered(`«[@${ALPHA_KEY}]»`).content,
        ]);

        h.renderAs((source) => `‹${source}›`);
        const settled = yield* h.settles("note.md");
        h.changeFile("note.md");
        expect(h.renders.in(el)).toEqual([
          rendered(`«[@${ALPHA_KEY}]»`).content,
        ]);
        yield* settled;

        expect(h.renders.in(el)).toEqual([
          rendered(`‹[@${ALPHA_KEY}]›`).content,
        ]);
        expect(el.firstElementChild).toBe(block);
        expect(el.querySelectorAll(`.${themeHook.citation}`)).toHaveLength(1);
        expect(h.rerenders()).toBe(0);
      }),
  );

  it.effect("fills a section in that rendered while its text was pending", () =>
    Effect.gen(function* () {
      const render = pendingRender();
      const h = yield* makeHarness({
        body: "Blah [@alpha].",
        formatCitations: () => render.pending,
      });
      const el = section("<p>Blah [@alpha].</p>");
      const settled = yield* h.settles("note.md");
      yield* h.process(el, h.viewedCtx(el));
      expect(h.renders.in(el)).toEqual([]);

      render.settle([rendered("«[@alpha]»")]);
      yield* settled;

      expect(h.renders.in(el)).toEqual([rendered("«[@alpha]»").content]);
      expect(el.querySelector(`.${themeHook.citation}`)).not.toBeNull();
      expect(h.rerenders()).toBe(0);
    }),
  );

  it.effect(
    "restores the source when a fresh read has no formatted citation",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ body: "Blah [@alpha]." });
        const el = section("<p>Blah [@alpha].</p>");
        yield* h.process(el, h.viewedCtx(el));
        expect(h.renders.in(el)).toEqual([
          rendered(`«[@${ALPHA_KEY}]»`).content,
        ]);

        h.stopFormatting();
        const settled = yield* h.settles("note.md");
        h.changeFile("note.md");
        yield* settled;

        const source = "[@alpha]";
        expect(
          renderedSection(el, source)
            .place(scanElement(renderedSection(el, source).input))
            .map((found) => found.source),
        ).toEqual(["[@alpha]"]);

        h.startFormatting();
        const formatted = yield* h.settles("note.md");
        h.changeFile("note.md");
        yield* formatted;

        expect(h.renders.in(el)).toEqual([
          rendered(`«[@${ALPHA_KEY}]»`).content,
        ]);
      }),
  );

  it.effect("keeps the formatted citation when a document read fails", () =>
    Effect.gen(function* () {
      let fail = false;
      const h = yield* makeHarness({
        body: "Blah [@alpha].",
        formatCitations: (sources) =>
          fail
            ? Promise.reject(new Error("render failed"))
            : Promise.resolve(sources.map((source) => rendered(`«${source}»`))),
      });
      yield* h.read("note.md");
      const el = section("<p>Blah [@alpha].</p>");
      yield* h.process(el, h.viewedCtx(el));
      expect(h.renders.in(el)).toEqual([rendered(`«[@${ALPHA_KEY}]»`).content]);

      fail = true;
      const settled = yield* h.settles("note.md");
      h.changeFile("note.md");

      const settledResult = yield* settled;
      expect(settledResult).toMatchObject({
        _tag: "Some",
        value: { held: { status: "failed" } },
      });
      expect(h.renders.in(el)).toEqual([rendered(`«[@${ALPHA_KEY}]»`).content]);
    }),
  );

  it.effect("leaves a section Obsidian tore down alone", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ body: "Blah [@alpha]." });
      const el = section("<p>Blah [@alpha].</p>");
      yield* h.process(el, h.viewedCtx(el));
      expect(h.activeLookups()).toBe(1);
      h.unloadSections();
      expect(h.activeLookups()).toBe(0);

      h.renderAs((source) => `‹${source}›`);
      const changed = yield* h.changes("note.md");
      h.changeFile("note.md");
      yield* changed;

      expect(h.renders.in(el)).toEqual([rendered(`«[@${ALPHA_KEY}]»`).content]);
    }),
  );
});
