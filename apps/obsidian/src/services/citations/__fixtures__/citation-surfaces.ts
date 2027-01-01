import { stubParseXml } from "@zotlit/citations/__fixtures__/pandoc/csl-xml.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { missingStyleChanges } from "@zotlit/citations/obsidian/pandoc/render-cache.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { Context, Effect, FileSystem, Layer, Stream } from "effect";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  App,
  LinkCache,
} from "obsidian";
import { expect } from "vitest";

import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { layerUnreadViewServices } from "#services/__fixtures__/view-atoms.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";
import { spliceFrontMatter } from "@zotlit/obsidian-kit/live-text.ts";
import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import { CitationLookup } from "@zotlit/citations/obsidian/citation-index/lookup-service.ts";
import { CitationIndex } from "@zotlit/citations/obsidian/citation-index/service.ts";
import {
  createCitationIndexHarness,
  GROUP_LIBRARY_ID,
  groupLibrary,
  KEY_A,
  KEY_B,
  LibraryScopeStub,
  personalLibrary,
} from "@zotlit/citations/__fixtures__/citation-index/test-harness.ts";
import type { CitationIndexHarness } from "@zotlit/citations/__fixtures__/citation-index/test-harness.ts";
import { inProcessParseClient } from "@zotlit/citations/core/citation-parse/in-process.ts";
import { CitationParse } from "@zotlit/citations/obsidian/citation-parse/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { readCitationPopover, citationPopoverNoteChanges } from "@zotlit/citations/desktop/citation-popover/layer.tsx";
import { inlineText } from "@zotlit/citations/obsidian/pandoc/inline-content.tsx";
import { copiedBibliographyText } from "@zotlit/citations/obsidian/references/copied-bibliography.ts";
import { holdReferencesModel, makeReferencesModel } from "@zotlit/citations/obsidian/references/model.ts";
import { documentPresentationTitle, documentPresentationBody, documentProfileRecovery } from "@zotlit/citations/obsidian/references/References.tsx";
import type { DocumentCitations } from "@zotlit/citations/obsidian/citation-text/present.ts";
import { firstText } from "@zotlit/citations/__fixtures__/citation-text.ts";
import { citationTextFixture } from "@zotlit/citations/__fixtures__/citation-text.ts";
import { CitationText } from "@zotlit/citations/obsidian/citation-text/service.ts";
import { openCitationEngine } from "@zotlit/citations/__fixtures__/citation-engine.ts";
import { openExportEngine } from "@zotlit/citations/__fixtures__/pandoc/export-engine.ts";
import type { ExportEngine } from "@zotlit/citations/obsidian/pandoc/engine.ts";
import { BibliographyRender } from "@zotlit/citations/obsidian/pandoc/render-cache.ts";
import { bibliographyRenderFixture } from "@zotlit/citations/__fixtures__/pandoc/render-cache.ts";
import { PandocEngine } from "@zotlit/citations/obsidian/pandoc/service.ts";
import { profileReader } from "@zotlit/notes/__fixtures__/profile/reader.ts";
import type { ProfileFixtureSettings as Settings } from "@zotlit/notes/__fixtures__/profile/reader.ts";
import type { ResolvedLiteratureNoteProfileBindings } from "@zotlit/notes/obsidian/profile/bindings.ts";
import { defaultProfileStyle } from "@zotlit/notes/obsidian/profile/profile-styles.ts";
import { ProfileStyles } from "@zotlit/citations/obsidian/pandoc/profile-styles.ts";
import {
  applySettings,
  buildSeededSettings,
} from "#obsidian/settings/__fixtures__/settings.ts";
import type { SettingsFixture } from "#obsidian/settings/__fixtures__/settings.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

type ProfileFixture = Pick<Settings, "profiles" | "defaultDocument">;
import { fakeFetchClient } from "@zotlit/plugin-kernel/__fixtures__/fake-fetch.ts";
import { ZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import { OpenDocumentsStub } from "@zotlit/citations/__fixtures__/citation-text/open-documents.ts";
import { seedWorksSql } from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { applyCitationPresentation } from "@zotlit/citations/obsidian/citation-presentation/presentation.ts";
import type { CitationPresentationChoice } from "@zotlit/citations/obsidian/citation-presentation/presentation.ts";
import { runPandocExport } from "@zotlit/citations/desktop/pandoc-export/register.ts";
import type { PandocExportDeps } from "@zotlit/citations/desktop/pandoc-export/register.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";


import { settleOn } from "./settle.ts";
import {
  answerExportModal,
  answerZotero,
  citedWorks,
  exportRun,
  resetCitationSurfaceMocks,
} from "./citation-surface-mocks.ts";
import type { CitedWork } from "./citation-surface-mocks.ts";
import { fixedLoad, readyChanges } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";

stubParseXml();

export const TIMEOUT = 60_000;

const CITATION_KEY = "doe2024";
export const SECOND_CITATION_KEY = "roe2025";

const DRAFT = "draft.md";
const DRAFT_BODY = `Cited @${CITATION_KEY}. Then @${SECOND_CITATION_KEY}.`;

export const EXPORT_NOTE = "export.md";
const LINKPATH = "Doe 2024";
export const EXPORT_BODY = `Cited [[${LINKPATH}]].\n`;

function zoteroRows(works: readonly CitedWork[]): string {
  return `
    ${seedWorksSql(works.map(({ work }) => work))}
    insert into libraries (libraryID, type) values (${GROUP_LIBRARY_ID}, 'group');
    insert into groups (groupID, libraryID, name) values (7, ${GROUP_LIBRARY_ID}, 'Group');
    insert into settings (setting, key, value) values ('account', 'userID', 1);
  `;
}

const CITED_WORK: CitedWork = {
  work: {
    itemID: 1,
    key: KEY_A,
    creators: [["Ann", "Zeta"]],
    title: "A study of nothing",
    date: "2020",
    citationKey: CITATION_KEY,
  },
  csl: {
    id: "zeta2020",
    type: "article-journal",
    title: "A study of nothing",
    author: [{ family: "Zeta", given: "Ann" }],
    issued: { "date-parts": [[2020]] },
  },
};

const SECOND_CITED_WORK: CitedWork = {
  work: {
    itemID: 2,
    key: KEY_B.slice(0, KEY_B.indexOf("g")),
    libraryID: GROUP_LIBRARY_ID,
    creators: [["Bo", "Alpha"]],
    title: "A second study of nothing",
    date: "2021",
    citationKey: SECOND_CITATION_KEY,
  },
  csl: {
    id: "alpha2021",
    type: "article-journal",
    title: "A second study of nothing",
    author: [{ family: "Alpha", given: "Bo" }],
    issued: { "date-parts": [[2021]] },
  },
};

export interface CitationVaultOptions {
  styles: Record<string, string>;
  settings: Partial<Settings> & Partial<ResolvedLiteratureNoteProfileBindings>;
  documentStyle?: unknown;
  documentLanguage?: unknown;
  documentProperties?: Record<string, unknown>;
  zoteroHoldsWork?: boolean;
  works?: Record<string, CitedWork>;
  draftBody?: string;
  exportBody?: string;
  sidebarOpen?: boolean;
  onMode?: (mode: number) => void;
  onCitationEntries?: (count: number) => void;
}

export interface CitationVault extends AsyncDisposable {
  editDraft(body: string): Promise<void>;
  snapshot(source: string): Promise<{ citation: string | undefined; entries: string[] }>;
  citationText(citekey?: string): Promise<string | undefined>;
  documentCitations(): Promise<DocumentCitations | null>;
  sidebarText(): Promise<string>;
  minimalSidebarText(): Promise<string>;
  popoverText(citekey?: string): Promise<string>;
  showPopover(citekey?: string): OpenPopover;
  copiedBibliography(): Promise<string>;
  copyOffered(): boolean;
  exportNote(override?: { styleId: string | null }): Promise<ExportedDocument>;
  vaultStyleMissing(): string | null;
  noteStyle(path: string): unknown;
  noteBody(path: string): string | undefined;
  setNoteStyle(declared: unknown): Promise<void>;
  setNoteLanguage(declared: unknown): Promise<void>;
  setPresentation(choice: CitationPresentationChoice): Promise<void>;
  setSettings(next: Partial<Settings>): Promise<void>;
}

export interface ExportedDocument {
  openedOn: string | null;
  html: string | null;
}

export interface OpenPopover extends Disposable {
  text(after?: string): Promise<string>;
}

export async function openCitationVault({
  styles,
  settings: overrides,
  documentStyle,
  documentLanguage,
  documentProperties = {},
  zoteroHoldsWork = true,
  works = { [KEY_A]: CITED_WORK, [KEY_B]: SECOND_CITED_WORK },
  draftBody = DRAFT_BODY,
  exportBody = EXPORT_BODY,
  sidebarOpen = true,
  onMode,
  onCitationEntries,
}: CitationVaultOptions): Promise<CitationVault> {
  resetCitationSurfaceMocks();
  if (zoteroHoldsWork) {
    for (const [key, work] of Object.entries(works)) citedWorks.set(key, work);
  }

  await using stack = new AsyncDisposableStack();
  const dataDir = stack.adopt(
    await mkdtemp(join(tmpdir(), "zotlit-citation-surfaces-")),
    (dir) => rm(dir, { recursive: true, force: true }),
  );
  await mkdir(join(dataDir, "styles"), { recursive: true });
  for (const [name, xml] of Object.entries(styles)) {
    await writeFile(join(dataDir, "styles", name), xml);
  }

  const { profiles, defaultDocument, ...persisted } = overrides;
  let profileFixture: ProfileFixture = { profiles, defaultDocument };
  const profileChanged = testEvent<void>();
  const settings = stack.use(await buildSeededSettings(persisted));
  const profileSettings = (): Settings => ({
    ...settings.bridge.runSync(settings.current),
    ...profileFixture,
  });
  const harness = stack.use(
    await createCitationIndexHarness(
      { [DRAFT]: draftBody, [EXPORT_NOTE]: exportBody },
      {
        settingsService: settings,
        zoteroRows: zoteroRows([...citedWorks.values()]),
        libraryScope: new LibraryScopeStub([personalLibrary(), groupLibrary()]),
      },
    ),
  );
  harness.metadataCache.fileCache.set(EXPORT_NOTE, {
    links: exportBody.includes(LINKPATH) ? [link(LINKPATH)] : [],
  });
  if (draftBody.includes(LINKPATH)) {
    harness.metadataCache.fileCache.set(DRAFT, { links: [link(LINKPATH)] });
  }
  const declared: { style: unknown; language: unknown } = {
    style: documentStyle,
    language: documentLanguage,
  };
  const properties = (): Record<string, unknown> => {
    const record: Record<string, unknown> = { ...documentProperties };
    if (declared.style !== undefined) record["zotlit-csl"] = declared.style;
    if (declared.language !== undefined) record["lang"] = declared.language;
    return record;
  };
  const writeProperties = (): void => {
    const written = properties();
    const frontmatter = Object.keys(written).length > 0 ? written : undefined;
    harness.vault.write(
      harness.metadataCache.files.get(EXPORT_NOTE)!,
      typeof declared.language === "string"
        ? `---\nlang: ${JSON.stringify(declared.language)}\n---\n\n${exportBody}`
        : exportBody,
    );
    for (const path of [DRAFT, EXPORT_NOTE]) {
      harness.metadataCache.setFrontmatter(
        harness.metadataCache.files.get(path)!,
        frontmatter,
      );
    }
  };
  writeProperties();

  const engine = stack.use(await openCitationEngine());
  const exportEngine = stack.use(await openExportEngine());
  const cache = stack.use(
    await bibliographyRenderFixture({
      profile: {
        changes: readyChanges(
          Stream.merge(settings.changes.pipe(Stream.drop(1)), profileChanged.stream),
        ),
        vaultStyleId: defaultProfileStyle,
      },
      db: harness.db,
      engine: {
        ...engine,
        citations: (request) => engine.citations(request).pipe(
          Effect.tap(({ entries, entryOrder }) => Effect.sync(() => {
            onCitationEntries?.(entries.length);
            onMode?.(request.includeBibliography ? 1 : entryOrder ? 2 : 0);
          })),
        ),
      },
      zoteroPref: { dataDir, moves: Stream.empty },
      settings,
      queryClient: harness.queryClient,
    }),
  );
  let vaultStyleMissing: string | null = null;
  stack.defer(
    subscribe(cache.runtime, missingStyleChanges(cache.changes), (styleId) => {
      vaultStyleMissing = styleId;
    }),
  );

  const citationText = stack.use(
    citationTextFixture({
      openDocuments: new OpenDocumentsStub(),
      profile: profileReader(profileSettings, harness.metadataCache),
      host: harness.host,
      citationIndex: harness.index,
      citationLookup: harness.lookup,
      noteIndex: harness.noteIndex,
      bibliographyRender: cache,
      queryClient: harness.queryClient,
    }),
  );

  harness.workspace.open(harness.draft);
  const profile = profileReader(profileSettings, harness.metadataCache);
  const viewRuntime = buildRuntime(
    Layer.mergeAll(
      layerUnreadViewServices,
      layerHost(harness.host),
      Layer.mock(LibraryScope, {current: Effect.sync(() => harness.libraryScope.current)}),
      Layer.succeed(CitationIndex, harness.runtime.runSync(CitationIndex)),
      Layer.succeed(
        CitationLookup,
        harness.lookup.runtime.runSync(CitationLookup),
      ),
      Layer.succeed(CitationText, citationText.runtime.runSync(CitationText)),
      Layer.succeed(
        BibliographyRender,
        cache.runtime.runSync(BibliographyRender),
      ),
      Layer.mock(ProfileStyles, {
        outcome: Effect.sync(() => profile.outcome),
        profileOf: (file) => Effect.sync(() => profile.profileOf(file)),
        vaultStyleId: defaultProfileStyle,
        changes: readyChanges(
          Stream.merge(settings.changes.pipe(Stream.drop(1)), profileChanged.stream),
        ),
      }),
      Layer.mock(ZoteroReads, {
        reads: harness.db.reads,
        events: harness.db.changed.pipe(
          Stream.map(() => ({ _tag: "changed" as const })),
        ),
        changes: Stream.merge(Stream.make(undefined), harness.db.changed).pipe(
          Stream.map(() => ({
            state: harness.db.state,
            error: null,
            moved: false,
            dbFileMissing: false,
            activeReadMode: null,
          })),
        ),
      }),
    ),
    stack,
  );
  const registry = stack.adopt(
    makeViewRegistry(await viewRuntime.context(), { idleTTL: 0 }),
    (registry) => registry.dispose(),
  );

  const waiters: (() => void)[] = [];
  const notify = (): void => {
    for (const resolve of waiters.splice(0)) resolve();
  };
  const changed = (): Promise<void> =>
    new Promise((resolve) => waiters.push(resolve));
  const model = makeReferencesModel();
  if (sidebarOpen) {
    stack.defer(holdReferencesModel(registry, model));
    stack.defer(registry.subscribe(model.state, notify));
  }
  stack.defer(
    subscribe(
      citationText.runtime,
      citationText.runtime.runSync(CitationText).events,
      notify,
    ),
  );
  const settle = (check: () => void): Promise<void> =>
    settleOn(changed, check, TIMEOUT / 2);

  const state = () => registry.get(model.state);
  const copyOffered = () => state().copy.kind === "ready";

  const source = (citekey: string) =>
    draftBody.includes(`[@${citekey}]`) ? `[@${citekey}]` : `@${citekey}`;

  const showPopover = (citekey: string = CITATION_KEY): OpenPopover => {
    const [indexedKey] = Object.entries(works).find(
      ([, { work }]) => work.citationKey === citekey,
    )!;
    const request = {
      sourcePath: DRAFT,
      works: [{ citekey, indexedKey }],
      shown: { citation: { source: source(citekey), keys: [] } },
    };
    let shown = "";
    const subscriptions = new DisposableStack();
    let stopRead: (() => void) | undefined;
    const refresh = () => {
      stopRead?.();
      stopRead = subscribe(viewRuntime, Stream.fromEffect(readCitationPopover(request).pipe(cannotFail("The fixture reads each popover from seeded data"))), ({note, blocks}) => {
        shown = [inlineText(note ?? []), ...blocks.flatMap(block => block.kind === "entry" ? [inlineText(block.marker ?? []), block.content ? inlineText(block.content) : block.summary] : [])].join(" ").trim();
        notify();
      });
    };
    subscriptions.defer(subscribe(viewRuntime, citationPopoverNoteChanges(viewRuntime.runSync(CitationText), DRAFT), refresh));
    subscriptions.defer(() => stopRead?.());
    refresh();
    return {
      async text(after) {
        await settle(() => {expect(shown).not.toBe(""); expect(shown).not.toBe(after);});
        return shown;
      },
      [Symbol.dispose]: () => subscriptions.dispose(),
    };
  };

  const exportDeps = exportAdapter({
    dataDir,
    engine: exportEngine,
    harness,
    settings,
    profileSettings,
    notifier: await buildRuntime(testNotifier().layer, stack).runPromise(Notifier),
  });

  const changeSidebar = async (change: () => void): Promise<void> => {
    const changed = Promise.withResolvers<void>();
    using cleanup = new DisposableStack();
    cleanup.defer(
      registry.subscribe(model.state, (state) => {
        if (state.copy.kind === "blocked") changed.resolve();
      }),
    );
    change();
    await changed.promise;
  };

  let exportAttempts = 0;
  const held = stack.move();
  return {
    async editDraft(body) {
      const invalidated = Promise.withResolvers<void>();
      const stop = subscribe(citationText.runtime, citationText.runtime.runSync(CitationText).events, (event) => {
        if (event.type === "changed" && event.path === DRAFT) invalidated.resolve();
      });
      try {
        harness.metadataCache.change(harness.draft, body);
        await invalidated.promise;
      } finally {
        stop();
      }
    },
    async snapshot(source) {
      return citationText.bridge.runPromise(Effect.gen(function* () {
        const list = yield* citationText.read(DRAFT, { includeBibliography: true });
        const text = yield* citationText.peek(DRAFT);
        return {
          citation: firstText(text?.value.formatted.get(source)),
          entries: list?.bibliography?.entries.map(entry => inlineText(entry.content)) ?? [],
        };
      }));
    },
    async citationText(citekey = CITATION_KEY) {
      const text = await citationText.bridge.runPromise(citationText.read(harness.draft.path));
      return firstText(text?.formatted.get(source(citekey)));
    },
    async documentCitations() {
      return citationText.bridge.runPromise(citationText.read(harness.draft.path));
    },
    async sidebarText() {
      await settle(() => expect(copyOffered()).toBe(true));
      return state().entries.flatMap(entry => entry.kind === "rendered" ? [inlineText(entry.marker ?? []), inlineText(entry.content)] : []).join(" ");
    },
    async minimalSidebarText() {
      await settle(() => expect(state().documentPresentationError).not.toBeNull());
      const failure = state().documentPresentationError!;
      return [documentPresentationTitle(failure), documentPresentationBody(failure), documentProfileRecovery(failure)?.label].join(" ");
    },
    async popoverText(citekey) {
      using shown = showPopover(citekey);
      return await shown.text();
    },
    showPopover,
    async copiedBibliography() {
      await settle(() => expect(copyOffered()).toBe(true));
      const snapshot = registry.get(model.snapshot);
      if (!snapshot) throw new Error("No bibliography to copy");
      return copiedBibliographyText(snapshot.entries);
    },
    copyOffered,
    async exportNote(override) {
      const destination = join(dataDir, `exported-${++exportAttempts}.html`);
      exportRun.destination = destination;
      exportRun.referencesStyleId = null;
      exportRun.override = override?.styleId;
      await runPandocExport(
        harness.metadataCache.files.get(EXPORT_NOTE)!,
        exportDeps,
      );
      return {
        openedOn: exportRun.referencesStyleId,
        html: await readFile(destination, "utf8").catch(() => null),
      };
    },
    vaultStyleMissing: () => vaultStyleMissing,
    noteStyle: (path): unknown =>
      harness.metadataCache.fileCache.get(path)?.frontmatter?.["zotlit-csl"],
    noteBody: (path) => harness.vault.bodies.get(path),
    async setNoteStyle(style) {
      await changeSidebar(() => {
        declared.style = style;
        writeProperties();
      });
    },
    async setNoteLanguage(language) {
      await changeSidebar(() => {
        declared.language = language;
        writeProperties();
      });
    },
    async setPresentation(choice) {
      const host = createObsidianHost({
        [DRAFT]: spliceFrontMatter("", properties()),
      });
      await applyCitationPresentation(host.app, host.file(DRAFT), choice);
      const written =
        host.metadataCache.getFileCache(host.file(DRAFT))?.frontmatter ?? {};
      await changeSidebar(() => {
        declared.style = written["zotlit-csl"];
        declared.language = written["lang"];
        writeProperties();
      });
    },
    async setSettings(next) {
      const { profiles, defaultDocument, ...persisted } = next;
      await changeSidebar(() => {
        applySettings(settings, settings.bridge, persisted);
        if ("profiles" in next || "defaultDocument" in next) {
          profileFixture = { ...profileFixture, profiles, defaultDocument };
          profileChanged.emit();
        }
      });
    },
    [Symbol.asyncDispose]: () => held[Symbol.asyncDispose](),
  };
}

function exportAdapter({
  dataDir,
  engine,
  harness,
  settings,
  profileSettings,
  notifier,
}: {
  notifier: Notifier["Service"];
  dataDir: string;
  engine: ExportEngine;
  harness: CitationIndexHarness;
  settings: SettingsFixture;
  profileSettings: () => Settings;
}): PandocExportDeps {
  return {
    app: stubService<App>("App", {}),
    vault: { basePath: dataDir, vaultName: "Test Vault" },
    bridge: settings.bridge,
    context: Context.make(
      ZoteroPref,
      stubService<ZoteroPref["Service"]>("ZoteroPref", {
        current: Effect.succeed(stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", { dataDir, httpPort: 23119 })),
        get: () => Effect.succeed(true),
      }),
    ).pipe(
      Context.add(ZoteroReads, stubService<ZoteroReads["Service"]>("ZoteroReads", { reads: harness.db.reads })),
      Context.add(CitationLookup, harness.lookup.runtime.runSync(CitationLookup)),
      Context.add(
        ProfileStyles,
        stubService<ProfileStyles["Service"]>("ProfileStyles", {
          ...fixedLoad({ state: "ready", value: null }),
          profileOf: (file) => Effect.sync(() => profileReader(profileSettings, harness.metadataCache).profileOf(file)),
          vaultStyleId: defaultProfileStyle,
        }),
      ),
      Context.add(
        CitationParse,
        stubService<CitationParse["Service"]>("CitationParse", {
          parse: (request, isCurrent) => inProcessParseClient.parse(request, isCurrent),
        }),
      ),
      Context.add(PluginHost, testPluginHost({ manifest: { id: "zotlit" } }).host),
      Context.add(
        FileSystem.FileSystem,
        Effect.runSync(FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer))),
      ),
      Context.add(Notifier, notifier),
      Context.add(
        Vault,
        stubService<Vault["Service"]>("Vault", {
          cachedRead: (file) => Effect.promise(() => harness.vault.cachedRead(file)),
        }),
      ),
      Context.add(
        MetadataCache,
        stubService<MetadataCache["Service"]>("MetadataCache", {
          fileCache: (file) => Effect.sync(() => harness.metadataCache.getFileCache(file)),
          firstLinkpathDest: (linkpath, sourcePath) =>
            Effect.sync(() => harness.metadataCache.getFirstLinkpathDest(linkpath, sourcePath)),
        }),
      ),
      Context.add(
        PandocEngine,
        stubService<PandocEngine["Service"]>("PandocEngine", {
          current: Effect.succeed({ kind: "ready", version: "test" }),
          changes: Stream.empty,
          getEngine: Effect.succeed(engine),
        }),
      ),
      Context.add(PluginSettings, settings),
      Context.add(ZoteroHttp, fakeFetchClient(answerZotero)),
    ),
    openModal: answerExportModal,
  };
}

function link(target: string): LinkCache {
  return {
    link: target,
    original: `[[${target}]]`,
    position: {
      start: { line: 0, col: 0, offset: 0 },
      end: { line: 0, col: target.length + 4, offset: 0 },
    },
  };
}
