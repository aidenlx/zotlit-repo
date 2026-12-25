import { Effect, Layer, Stream } from "effect";
import type { TFile } from "obsidian";

import type { HostSources } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { vaultError } from "@zotlit/plugin-kernel/vault-errors.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type {
  ZoteroReadsEvent,
  ZoteroReadsState,
} from "@zotlit/zotero-reads/client/service.ts";

import { changeSignal } from "./change-signal.ts";
import { layerUnreadViewServices } from "./view-atoms.ts";
import { CitationLookup } from "#obsidian/citation-index/lookup-service.ts";
import type { CitationLookupState } from "#obsidian/citation-index/lookup-service.ts";
import { CitationIndex } from "#obsidian/citation-index/service.ts";
import type {
  CitationIndexEvent,
  DocumentCitationSet,
  FollowedDocument,
} from "#obsidian/citation-index/service.ts";
import type { DocumentCitations } from "#obsidian/citation-text/present.ts";
import { CitationText } from "#obsidian/citation-text/service.ts";
import { CitekeyEditor } from "#obsidian/citekey-editor/service.ts";
import { BibliographyRender } from "#obsidian/pandoc/render-cache.ts";
import type {
  BibliographyRenderOutcome,
  BibliographyRenderEvent,
} from "#obsidian/pandoc/render-cache.ts";
import { PANDOC_ENGINE, PandocEngine } from "#obsidian/pandoc/service.ts";
import { profileReader } from "./profiles.ts";
import { ProfileStyles } from "#obsidian/pandoc/profile-styles.ts";

import { holdReferencesModel, makeReferencesModel } from "#desktop/references/model.ts";
import { fixedLoad } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";

export interface ReferencesHostOptions {
  sources?: HostSources;
  services?: Layer.Layer<CitationIndex | CitationLookup>;
  zoteroEvents?: Stream.Stream<ZoteroReadsEvent>;
  zoteroState?: ZoteroReadsState;
  getDocumentCitationSet?: CitationIndex["Service"]["getDocumentCitationSet"];
  render?: BibliographyRender["Service"]["render"];
  openIndexedKey?: CitekeyEditor["Service"]["openIndexedKey"];
}

export async function makeReferencesHost(options: ReferencesHostOptions = {}) {
  const vault = new MemoryVault();
  const metadataCache = new MemoryMetadataCache();
  const workspace = new MemoryWorkspace({ layoutReady: true });
  const profile = profileReader(undefined, metadataCache);
  const lookupEvents = testEvent<CitationLookupState>();
  let lookup: CitationLookupState = {
    status: "fresh",
    revision: "1",
    stopped: false,
  };
  const zotero = testEvent<ZoteroReadsEvent>();
  const bibliography = testEvent<BibliographyRenderEvent>();
  const text =
    testEvent<
      import("#obsidian/citation-text/service.ts").CitationTextEvent
    >();
  const index = testEvent<CitationIndexEvent>();
  const scans: (PromiseWithResolvers<DocumentCitationSet> & { file: TFile })[] =
    [];
  const renders: PromiseWithResolvers<BibliographyRenderOutcome>[] = [];
  const cancelled: string[] = [];
  const cancelledRenders: number[] = [];
  const changed = changeSignal();
  let heldCitations: DocumentCitations | null = null;
  const scan = (file: TFile) =>
    Effect.tryPromise({
      try: (signal) => {
        const read = {
          ...Promise.withResolvers<DocumentCitationSet>(),
          file,
        };
        scans.push(read);
        changed.notify();
        signal.addEventListener("abort", () => {
          cancelled.push(file.path);
          changed.notify();
        });
        return read.promise;
      },
      catch: vaultError("cachedRead", file.path),
    });
  const stack = new AsyncDisposableStack();
  const runtime = buildRuntime(
    Layer.mergeAll(
      layerUnreadViewServices,
      layerHost(options.sources ?? { vault, metadataCache, workspace }),
      Layer.mock(ProfileStyles, {
        ...fixedLoad({ state: "ready", value: null }),
        profileOf: (file) => Effect.sync(() => profile.profileOf(file)),
        vaultStyleId: () => null,
      }),
      Layer.mock(CitationLookup, {
        changes: Stream.concat(
          Stream.suspend(() => Stream.make(lookup)),
          lookupEvents.stream,
        ),
      }),
      Layer.mock(CitationIndex, {
        events: index.stream,
        followDocument: (file) =>
          followDocument(
            file,
            options.getDocumentCitationSet ?? scan,
            index.stream,
          ),
      }),
      Layer.mock(CitationText, {
        events: text.stream,
        peek: () =>
          Effect.sync(() =>
            heldCitations === null
              ? null
              : {
                  value: heldCitations,
                  status: "fresh",
                  settled: Promise.resolve(heldCitations),
                },
          ),
      }),
      Layer.mock(PandocEngine, {
        pack: PANDOC_ENGINE.pack,
        changes: Stream.make({ kind: "ready", version: "test" }),
      }),
      Layer.mock(BibliographyRender, {
        state: Effect.succeed({
          vaultPresentation: { styleId: null, locale: null },
          missingStyle: null,
        }),
        events: bibliography.stream,
        render:
          options.render ??
          (() =>
            Effect.promise((signal) => {
              const render = Promise.withResolvers<BibliographyRenderOutcome>();
              const number = renders.push(render);
              changed.notify();
              signal.addEventListener("abort", () => {
                cancelledRenders.push(number);
                changed.notify();
              });
              return render.promise;
            })),
      }),
      Layer.mock(CitekeyEditor, {
        openIndexedKey: options.openIndexedKey ?? (() => Effect.void),
      }),
      Layer.mock(ZoteroReads, {
        reads: stubService<ZoteroReads["Service"]["reads"]>(
          "ZoteroReadsApi",
          {},
        ),
        events: options.zoteroEvents ?? zotero.stream,
        changes: Stream.make(
          options.zoteroState ?? {
            state: "ready",
            error: null,
            moved: false,
            dbFileMissing: false,
            activeReadMode: null,
          },
        ),
      }),
      options.services ?? Layer.empty,
    ),
    stack,
  );
  const registry = makeViewRegistry(await runtime.context(), { idleTTL: 0 });
  return {
    registry,
    vault,
    metadataCache,
    workspace,
    scans,
    renders,
    cancelled,
    cancelledRenders,
    changed,
    index,
    text,
    bibliography,
    follow: (path: string | null) => {
      const file = path ? (vault.getFileByPath(path) ?? vault.add(path)) : null;
      if (file)
        file.extension = file.path.slice(file.path.lastIndexOf(".") + 1);
      workspace.open(file);
      return file;
    },
    setLookup: (
      status: CitationLookupState["status"],
      revision = lookup.revision,
    ) => {
      lookup = { ...lookup, status, revision };
      lookupEvents.emit(lookup);
    },
    setCitationText: (path: string, value: DocumentCitations | null) => {
      heldCitations = value;
      text.emit({ type: "changed", path });
    },
    changeZotero: () => zotero.emit({ _tag: "changed" }),
    invalidate: () => bibliography.emit({ _tag: "invalidated" }),
    openSession: () => {
      const model = makeReferencesModel();
      const release = holdReferencesModel(registry, model);
      return {
        model,
        state: () => registry.get(model.state),
        [Symbol.dispose]: release,
      };
    },
    close: async () => {
      registry.dispose();
      await stack.disposeAsync();
    },
  };
}
function followDocument<E>(
  file: TFile,
  read: (file: TFile) => Effect.Effect<DocumentCitationSet, E>,
  events: Stream.Stream<CitationIndexEvent>,
): Stream.Stream<FollowedDocument, E> {
  let followed: FollowedDocument | null = null;
  const reread = Effect.map(read(file), (set) => {
    followed = { set, shifts: [] };
    return followed;
  });
  return Stream.merge(
    Stream.make(null),
    events.pipe(
      Stream.filter(
        (event) => event.type !== "changed" || event.path === file.path,
      ),
    ),
  ).pipe(
      Stream.mapEffect((event) => {
        if (event?.type !== "changed" || !event.shifts || !followed)
          return reread;
        followed = {
          set: followed.set,
          shifts: [...followed.shifts, event.shifts.runs],
        };
        return Effect.succeed(followed);
      }),
  );
}

export type ReferencesHost = Awaited<ReturnType<typeof makeReferencesHost>>;
