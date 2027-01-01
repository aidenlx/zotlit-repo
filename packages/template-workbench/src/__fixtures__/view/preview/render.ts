import { layerNoExcerpts } from "@zotlit/annotations/__fixtures__/excerpt-image/preparation.ts";
import type { ExcerptPreparation } from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import { Layer } from "effect";
import type { PartialPreviewSelection, RenderRequest } from "#core/render/index.ts";
import { runOnView } from "@zotlit/obsidian-kit/__fixtures__/view-runner.ts";
import { makePreviewRenderer } from "#desktop/view/preview/render.ts";
import type { PreviewRenderDeps, PreviewRenderResult } from "#desktop/view/preview/render.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { layerHostApp } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { HostFiles } from "@zotlit/host-files/obsidian/service.ts";
import { layerUnreadViewServices } from "@zotlit/notes/__fixtures__/view-atoms.ts";
import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import { CitationLookup } from "@zotlit/citations/obsidian/citation-index/lookup-service.ts";
import { CitationParse } from "@zotlit/citations/obsidian/citation-parse/service.ts";
import { BibliographyRender } from "@zotlit/citations/obsidian/pandoc/render-cache.ts";
import { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { HeldReadFailed } from "@zotlit/plugin-services/core/query-client/service.ts";
import { DEFAULT_PROFILE_SOURCE } from "#core/render/index.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import type { SubscriptionRuntime } from "@zotlit/plugin-kernel/effect-stream.ts";
import type { TemplateDataDeps } from "@zotlit/notes/obsidian/template/data.ts";
import type { ParseClient } from "@zotlit/citations/core/citation-parse/client.ts";
import type { CitationLookupRequest, CitationLookupAnswer } from "@zotlit/zotero-reads/contract/citation-lookup.ts";
import type { EffectivePresentation } from "@zotlit/citations/obsidian/pandoc/document-presentation.ts";
import { updateDefaultLiteratureNoteProfileBindings } from "@zotlit/notes/obsidian/profile/settings.ts";

type PromiseMethods<T> = {
  [K in keyof T]: T[K] extends (...args: infer P) => Effect.Effect<infer A, infer _E, infer _R>
    ? (...args: P) => Promise<A> : never;
};

interface PreviewHostDeps extends TemplateDataDeps {
  runtime: SubscriptionRuntime;
  app: App;
  settings: Pick<PluginSettings["Service"], "current">;
  noteIndex: { getNotesByItemKey(key: string): TFile[] };
  bridge: Pick<EffectBridge, "runSync">;
  zoteroReads: Pick<ReturnType<typeof inProcessReadsService>, "acquireRead" | "events">;
  templates: Pick<Template["Service"], "render" | "renderCitation" | "renderCitationSource" | "renderPartialSource" | "prepareLiteratureNoteTemplateSource" | "frontmatterFields" | "javascriptTemplatesEnabled" | "compileEvents">;
  profile: Pick<Profile["Service"], "resolveProfile" | "getBuiltInSource" | "profiles">;
  citationParse: Pick<ParseClient, "parse">;
  citationLookup: { read(request: CitationLookupRequest): Promise<CitationLookupAnswer> };
  bibliographyRender: Pick<PromiseMethods<BibliographyRender["Service"]>, "renderCitations" | "readCitations" | "readBibliography"> & {
    readonly vaultPresentation: EffectivePresentation;
    readonly changed: Stream.Stream<never>;
    readonly settled: Stream.Stream<never>;
    readonly invalidated: Stream.Stream<void>;
    readonly "style-missing": Stream.Stream<never>;
  };
}
import { Option, Queue, Stream } from "effect";
import { buildSettings } from "@zotlit/notes/__fixtures__/settings.ts";
import { inProcessParseClient } from "@zotlit/citations/core/citation-parse/in-process.ts";
import { lookupAnswer } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import type { App, Events, TFile } from "obsidian";
import { Effect } from "effect";
import { expect, vi } from "vitest";
import { createClient } from "@zotlit/db/__fixtures__/client";
import { createFixtureSchema } from "@zotlit/db-testing";
import { snapshotRevision } from "@zotlit/zotero-reads/desktop/snapshot-revision.ts";
import { exportItemSnapshot } from "@zotlit/zotero-reads/worker/snapshot/export.ts";
import type { RenderedCitation } from "@zotlit/citations/core/pandoc/rendered.ts";

import { buildTemplate } from "@zotlit/notes/__fixtures__/template.ts";
import { createObsidianHost, PluginStub } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { inProcessReadsService, sharedClientOpener } from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { templateDataHandle } from "#__fixtures__/cli.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { profilesReady } from "@zotlit/notes/__fixtures__/profile/registry.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

type EventSource = Pick<Events, "on" | "offref">;

function eventMethods(source: EventSource) {
  return {
    on: (name: string, callback: (...args: never[]) => unknown) =>
      source.on(name, (...args: unknown[]) =>
        Reflect.apply(callback, undefined, args),
      ),
    offref: (ref: Parameters<EventSource["offref"]>[0]) => source.offref(ref),
  };
}

export const PROFILE_SOURCE = `---
id: paper
name: Paper
version: 1.0.0
contract: 5
filename: '{{ zt.title }}'
citationStyle: numeric
frontmatter:
  - key: title
    merge: replace
    expr: zt.title
  - key: tags
    merge: append
    value: [review]
---
# {{ zt.title }}

{% managed %}Managed {{ zt.title }}.
{% for annotation in zt.annotations %}{% render 'annotation' with annotation as zt %}{% endfor %}{% endmanaged %}

Personal space.
--- zotlit:annotation ---
> [!quote]
> {{ zt.text }}
`;
export const SAVED_NOTE = `---
title: Old title
private: Keep this
number: 7
tags: [mine]
---
Personal introduction.

%%zt-managed%%
Old generated body.
%%/zt-managed%%

Personal conclusion.
`;

export async function createRenderFixture(options: { existing?: string; lateIndex?: boolean; javascript?: boolean; wikilinks?: boolean; defaultStyle?: string; partials?: Record<string, string>; frontmatterFields?: Settings["note.frontmatter-fields"]; excerpts?: Layer.Layer<ExcerptPreparation> } = {}) {
  const client = createClient(":memory:");
  const sqlite = client.sqlite;
  createFixtureSchema(sqlite);
  sqlite.exec(`
    insert into libraries (libraryID, type, editable, filesEditable) values (1, 'user', 1, 1);
    insert into itemTypes (itemTypeID, typeName) values (1, 'journalArticle'), (2, 'attachment'), (3, 'annotation');
    insert into fieldsCombined (fieldID, fieldName, custom) values (1, 'title', 0), (2, 'citationKey', 0);
    insert into itemDataValues (valueID, value) values (1, 'Better figures'), (2, 'figures2014');
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
      (1, 1, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'MAIN2345'),
      (2, 2, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'ATCH2345'),
      (3, 3, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'ANNA2345');
    insert into itemData (itemID, fieldID, valueID) values (1, 1, 1), (1, 2, 2);
    insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path) values (2, 1, 0, 'application/pdf', 'storage:paper.pdf');
    insert into itemAnnotations (itemID, parentItemID, type, authorName, text, comment, color, pageLabel, sortIndex, position, isExternal)
      values (3, 2, 1, null, 'Use readable figures.', null, '#ffd400', '2', '00000|000001|00000', '{"pageIndex":1,"rects":[]}', 0);
  `);
  const host = createObsidianHost();
  const { vault } = host;
  const file = options.existing === undefined ? null : vault.addFile("notes/paper.md", options.existing);
  for (const [name, source] of Object.entries(options.partials ?? {}))
    vault.addFile(`templates/zotlit-partial.${name}.md`, source);
  const memory = new Map<string, unknown>(options.javascript ? [["zotlit-javascript-templates", "1"]] : []);
  const requestSaveLayout: App["workspace"]["requestSaveLayout"] =
    Object.assign(vi.fn(() => requestSaveLayout), {
      cancel: () => requestSaveLayout,
      run: () => undefined,
    });
  const app = stubService<App>("App", {
    scope: stubService<App["scope"]>("Scope", {}),
    vault: stubService<App["vault"]>("Vault", {
      ...eventMethods(vault),
      read: (file) => vault.read(file),
      cachedRead: (file) => vault.cachedRead(file),
      process: (file, fn) => vault.process(file, fn),
      create: (path, data) => vault.create(path, data),
      trash: async (file) => vault.deleteFile(file.path),
      getConfig: ((key: string) =>
        key === "attachmentFolderPath" ? "/" : false) as App["vault"]["getConfig"],
      getFileByPath: (path) => vault.getFileByPath(path),
      getFolderByPath: (path) => vault.getFolderByPath(path),
      getAbstractFileByPath: (path) => vault.getAbstractFileByPath(path),
      getAbstractFileByPathInsensitive: (path) =>
        vault.getAbstractFileByPathInsensitive(path),
      getRoot: () => vault.getRoot(),
      getMarkdownFiles: () => vault.getMarkdownFiles(),
    }),
    fileManager: stubService<App["fileManager"]>("FileManager", {
      generateMarkdownLink: (target: { path: string }) =>
        `[[${target.path}]]`,
    }),
    workspace: stubService<App["workspace"]>("Workspace", {
      ...eventMethods(host.workspace),
      onLayoutReady: (callback) => host.workspace.onLayoutReady(callback),
      getActiveFile: () => host.workspace.getActiveFile(),
      getActiveViewOfType: (type) => host.workspace.getActiveViewOfType(type),
      updateOptions: () => host.workspace.updateOptions(),
      iterateAllLeaves: (callback) => host.workspace.iterateAllLeaves(callback),
      requestSaveLayout,
    }),
    metadataCache: stubService<App["metadataCache"]>("MetadataCache", {
      ...eventMethods(host.metadataCache),
      getFirstLinkpathDest: (path: string) => path === "notes/paper.md" ? file : null,
      getFileCache: () => ({ frontmatter: { "zotero-key": "MAIN2345" } }),
      onCleanCache: (callback) => host.metadataCache.onCleanCache(callback),
    }),
    loadLocalStorage: (key: string) => memory.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => memory.set(key, value),
  });
  const plugin = new PluginStub(app, { __VERSION__: 1, "note.template-conversion-pending": true, "citation.wikilink-citations": options.wikilinks ?? false, ...(options.frontmatterFields && { "note.frontmatter-fields": options.frontmatterFields }) });
  const identity = (raw: unknown) => raw;
  const settings = await buildSettings({ plugin, migrateLegacy: identity, migrateV1: identity, migrateV2: identity, migrateV3: identity, migrateV4: identity, migrateV5: identity, migrateV6: identity, migrateV7: identity, migrateV8: identity, migrateV9: identity, migrateV10: identity, migrateV11: identity });
  await settings.bridge.runPromise(settings.loaded);
  if (options.defaultStyle)
    settings.bridge.runSync(
      updateDefaultLiteratureNoteProfileBindings(settings, {
        "citation.references-style": options.defaultStyle,
      }),
    );
  const templates = await buildTemplate({ app, settings });
    const renderCitations = vi.fn<PreviewHostDeps["bibliographyRender"]["renderCitations"]>(async (sources, _items, presentation) => {
    const content = presentation?.styleId === "numeric" ? "[1]" : "(Rougier 2014)";
    const value: RenderedCitation[] = sources.map(() => ({ content: [{ t: "Str", c: content }], citations: [{ id: "MAIN2345", mode: "normal" }] }));
    return { kind: "held", key: "fixture", record: { value, status: "fresh", settled: Promise.resolve(value) } };
  });
  const readCitations = vi.fn<PreviewHostDeps["bibliographyRender"]["readCitations"]>(async (sources, items, options) => {
    const outcome = await renderCitations(sources, items, options?.presentation);
    return outcome.kind === "held" ? outcome.record.value : null;
  });
  const zoteroReads = inProcessReadsService(sharedClientOpener(client));
  await Effect.runPromise(zoteroReads.reads.Libraries({}));
  const opened = await Effect.runPromise(Stream.runHead(Stream.filter(zoteroReads.changes, (current) => current.state !== "loading")));
  expect(Option.getOrThrow(opened).state).toBe("ready");
  let indexed = !options.lateIndex;
  const whenIndexed = Effect.sync(() => { indexed = true; });
  const notesOf = (key: string) => (indexed && file && key === "MAIN2345" ? [file] : []);
  const handles = new AsyncDisposableStack();
  const excerpts = options.excerpts ?? layerNoExcerpts;
  const templateData = templateDataHandle(handles, {
    app,
    zoteroReads: zoteroReads.runtime.runSync(ZoteroReads),
    template: templates.runtime.runSync(Template),
    settings,
    noteIndex: { getNotesByItemKey: (key) => Effect.sync(() => notesOf(key)), getImportedNoteByNoteKey: () => Effect.succeed([]), whenIndexed },
    zoteroPref: { dataDir: "/Zotero", baseAttachmentPath: null },
    excerpts,
  });
  const deps = { runtime: settings.runtime, bridge: settings.bridge,
    citationParse: inProcessParseClient,
    app, settings, templates, templateData,
    profile: stubService<PreviewHostDeps["profile"]>("Profile", { resolveProfile: () => Effect.undefined, getBuiltInSource: Effect.succeed(DEFAULT_PROFILE_SOURCE), profiles: Effect.succeed([]) }),
    zoteroReads,
    noteIndex: { getNotesByItemKey: notesOf },
    citationLookup: {
      read: async ({citekeys = [], indexedKeys = []}) => lookupAnswer(
        Object.fromEntries(citekeys.map((key) => [key, key === "figures2014" ? { kind: "unique", item: { itemID: 1, libraryID: 1, key: "MAIN2345", indexedKey: "MAIN2345" } } : {kind: "missing"}])),
        Object.fromEntries(indexedKeys.map((key) => [key, key === "MAIN2345" ? "figures2014" : null])),
      ),
    },
    bibliographyRender: { changed: Stream.empty, settled: Stream.empty, invalidated: Stream.empty, "style-missing": Stream.empty, renderCitations, readCitations, readBibliography: async (..._args: Parameters<PreviewHostDeps["bibliographyRender"]["readBibliography"]>) => null, vaultPresentation: { styleId: null, locale: null } },
  } satisfies PreviewHostDeps;
  const cancelled: number[] = [];
  const cancels = Effect.runSync(Queue.unbounded<void>());
  const service = zoteroReads.runtime.runSync(ZoteroReads);
  const template = templates.runtime.runSync(Template);
  const runtime = buildRuntime(Layer.mergeAll(
    layerUnreadViewServices,
    Layer.mock(HostFiles, {}),
    excerpts,
    layerHostApp(app),
    Layer.succeed(PluginSettings, settings),
    Layer.mock(NoteIndex, { getNotesByItemKey: (key) => Effect.sync(() => deps.noteIndex.getNotesByItemKey(key)), getImportedNoteByNoteKey: () => Effect.succeed([]), whenIndexed }),
    Layer.mock(ZoteroPref, { current: Effect.succeed(stubService<ZoteroPref["Service"]["current"] extends Effect.Effect<infer A, unknown, unknown> ? A : never>("ZoteroPrefSnapshot", { dataDir: "/Zotero", baseAttachmentPath: null })) }),
    Layer.succeed(ZoteroReads, { ...service,
      snapshot: Effect.map(Effect.acquireDisposable(Effect.promise((signal) => { signal.addEventListener("abort", () => { cancelled.push(cancelled.length + 1); Queue.offerUnsafe(cancels, undefined); }); return deps.zoteroReads.acquireRead(); }).pipe(Effect.interruptible)), (lease) => lease.reads),
      events: Stream.suspend(() => deps.zoteroReads.events),
    }),
    Layer.succeed(Template, { ...template,
      render: (name, data) => Effect.suspend(() => deps.templates.render(name, data)),
      renderPartialSource: (source, data, options) => Effect.suspend(() => deps.templates.renderPartialSource(source, data, options)),
      renderCitationSource: (source, data) => Effect.suspend(() => deps.templates.renderCitationSource(source, data)),
      prepareLiteratureNoteTemplateSource: (source) => Effect.suspend(() => deps.templates.prepareLiteratureNoteTemplateSource(source)),
      compileEvents: Stream.unwrap(Effect.sync(() => deps.templates.compileEvents)),
    }),
    Layer.mock(Profile, { resolveProfile: (selector) => Effect.suspend(() => deps.profile.resolveProfile(selector)), getBuiltInSource: Effect.suspend(() => deps.profile.getBuiltInSource), changes: Stream.unwrap(Effect.suspend(() => Effect.map(deps.profile.profiles, (profiles) => profilesReady({ profiles }).changes)).pipe(cannotFail("the fixture gives its Profiles"))) }),
    Layer.mock(CitationParse, { ...inProcessParseClient, parse: (request) => Effect.suspend(() => deps.citationParse.parse(request)) }),
    Layer.mock(CitationLookup, { read: (request) => Effect.promise(() => deps.citationLookup.read(request)) }),
    Layer.mock(BibliographyRender, {
      state: Effect.sync(() => ({ missingStyle: null, vaultPresentation: deps.bibliographyRender.vaultPresentation })),
      events: Stream.unwrap(Effect.sync(() => Stream.map(deps.bibliographyRender.invalidated, () => ({ _tag: "invalidated" as const })))),
      renderCitations: (...args) => Effect.promise(() => deps.bibliographyRender.renderCitations(...args)),
      readCitations: (...args) => Effect.tryPromise({ try: () => deps.bibliographyRender.readCitations(...args), catch: heldReadFailed }),
      readBibliography: (...args) => Effect.tryPromise({ try: () => deps.bibliographyRender.readBibliography(...args), catch: heldReadFailed }),
    }),
  ), handles);
  const registry = makeViewRegistry(await runtime.context(), { idleTTL: 0 });
  handles.defer(() => registry.dispose());
  const previewDeps = Object.assign(deps, { registry });
  const writes = { create: vi.spyOn(vault, "create"), process: vi.spyOn(vault, "process"), modify: vi.spyOn(vault, "modifyFile") };
  const snapshot = exportItemSnapshot(client, { key: "MAIN2345", library: { type: "personal" } }, { provenance: { kind: "connected", installationId: "fixture", vault: "preview" }, revision: snapshotRevision });
  return { cancelled, cancel: Queue.take(cancels), deps: previewDeps, settings, templates, client, snapshot, host, vault, zoteroReads, renderCitations, writes, async [Symbol.asyncDispose]() { await handles.disposeAsync(); await templates[Symbol.asyncDispose](); await settings[Symbol.asyncDispose](); await zoteroReads[Symbol.asyncDispose](); sqlite.close(); } };
}

const heldReadFailed = (cause: unknown) => HeldReadFailed.make({ message: String(cause), cause });

export function renderPreviewTemplate(deps: PreviewRenderDeps, request: RenderRequest): Promise<PreviewRenderResult> {
  return runOnView(deps.registry, makePreviewRenderer(deps).render(request));
}
export const renderPreviewProfile = renderPreviewTemplate;
export function renderRegisteredPartial(deps: PreviewRenderDeps, request: RenderRequest, partial: PartialPreviewSelection): Promise<string> {
  return runOnView(deps.registry, makePreviewRenderer(deps).partial(request, partial));
}
