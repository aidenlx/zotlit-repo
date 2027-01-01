import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { Context, Effect, Layer, Schema, Stream } from "effect";

import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { AbortError } from "@zotlit/plugin-kernel/abort-error.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import {
  HeldReadFailed,
  QueryClients,
  layerQueryClients,
} from "@zotlit/plugin-services/core/query-client/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { layerInstalledCitationStyles } from "#desktop/pandoc/citation-styles-layer.ts";
import type { CitationEngineApi } from "#obsidian/citation-engine/engine.ts";
import { CitationEngine } from "#obsidian/citation-engine/service.ts";
import { BibliographyRender } from "#obsidian/pandoc/render-cache.ts";
import type { RenderReadError } from "#obsidian/pandoc/render-cache.ts";
import { layerBibliographyRender } from "#obsidian/pandoc/render-cache-layer.ts";
import { ProfileStyles } from "#obsidian/pandoc/profile-styles.ts";

export function renderFailure(error: unknown): RenderReadError {
  if (Schema.is(HeldReadFailed)(error)) return error;
  if (AbortError.test(error)) return new AbortError(error.message);
  return HeldReadFailed.make({
    message: Error.isError(error) ? error.message : String(error),
    cause: error,
  });
}

export interface BibliographyRenderFixtureOptions {
  profile: Pick<ProfileStyles["Service"], "changes"> &
    Partial<Pick<ProfileStyles["Service"], "vaultStyleId">>;
  db: Pick<ZoteroReads["Service"], "events">;
  engine: CitationEngineApi<never>;
  zoteroPref: {
    readonly dataDir: string;
    readonly moves: Stream.Stream<void>;
  };
  settings: Pick<PluginSettings["Service"], "current" | "changes">;
  queryClient?: Pick<
    QueryClients["Service"],
    "changes" | "ask" | "readFresh" | "peek" | "invalidate" | "watch"
  >;
}

export async function bibliographyRenderFixture(
  options: BibliographyRenderFixtureOptions,
  context: Context.Context<never> = Context.empty(),
) {
  await using stack = new AsyncDisposableStack();

  const prefs = new Map();
  const prefSnapshot = () => ({
    prefs,
    dataDir: options.zoteroPref.dataDir,
    dataDirOverride: null,
    state: "ready" as const,
    resolvedProfileDir: null,
    profileDirOverride: null,
    databasePath: "",
    sourceId: null,
    acceptedSourceIds: [],
    baseAttachmentPath: null,
    httpPort: null,
  });
  const query = options.queryClient;
  const queryLayer = query
    ? Layer.succeed(
        QueryClients,
        stubService<QueryClients["Service"]>("QueryClients", {
          ...query,
        }),
      )
    : layerQueryClients;
  const layer = layerBibliographyRender.pipe(
    Layer.provide(layerInstalledCitationStyles),
    Layer.provide(
      Layer.mergeAll(
        queryLayer,
        NodeFileSystem.layer,
        testPluginHost().layer,
        Layer.succeed(
          ProfileStyles,
          stubService<ProfileStyles["Service"]>("ProfileStyles", {
            changes: options.profile.changes,
            vaultStyleId: options.profile.vaultStyleId ?? (() => null),
          }),
        ),
        Layer.succeed(
          ZoteroReads,
          stubService<ZoteroReads["Service"]>("ZoteroReads", {
            events: options.db.events,
          }),
        ),
        Layer.succeed(CitationEngine, CitationEngine.of(options.engine)),
        Layer.succeed(
          ZoteroPref,
          stubService<ZoteroPref["Service"]>("ZoteroPref", {
            current: Effect.sync(prefSnapshot),
            changes: options.zoteroPref.moves.pipe(
              Stream.map(() => ({ ...prefSnapshot(), prefs: new Map() })),
              Stream.prepend([prefSnapshot()]),
            ),
          }),
        ),
        Layer.succeed(
          PluginSettings,
          stubService<PluginSettings["Service"]>("PluginSettings", {
            current: options.settings.current,
            changes: options.settings.changes,
          }),
        ),
        testPluginHost({ manifest: { id: "zotlit" } }).layer,
      ),
    ),
  );
  const runtime = buildRuntime(
    layer.pipe(Layer.provideMerge(Layer.succeedContext(context))),
    stack,
  );
  await runtime.context();
  const cache = runtime.runSync(BibliographyRender);
  const owned = stack.move();
  return Object.assign(cache, {
    runtime,
    bridge: effectBridge(runtime),
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  });
}
