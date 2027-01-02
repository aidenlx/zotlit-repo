import type { Settings, SettingsDefinition } from "#core/settings/schema.ts";
import type { ZoteroPrefSnapshot } from "#core/zotero-pref/service.ts";
import { Effect, Layer } from "effect";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";

import { layerLocalServer } from "#desktop/local-server/layer.ts";

import { applySettings, layerTestSettings } from "#__fixtures__/settings.ts";
import { LocalServer } from "#core/local-server/service.ts";
import { ZoteroPref } from "#core/zotero-pref/service.ts";
import { LibrarySource } from "#obsidian/library-source/service.ts";
import { NoteIndex } from "#obsidian/note-index/service.ts";
import { PluginSettings } from "#obsidian/settings/service.ts";

export const LOCAL_TOKEN = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
export const PLUGIN_VERSION = "2.3.0";

interface SeededSettings {
  readonly definition: SettingsDefinition;
  readonly overrides: Partial<Settings>;
}

export interface LocalServerFixtureOptions {
  readonly noteIndex?: Partial<
    Pick<NoteIndex["Service"], "whenIndexed" | "getIndexedItemKeys">
  >;
  readonly localItemIds?: boolean;
}

export async function buildLocalServer(
  { definition, overrides }: SeededSettings,
  stack: AsyncDisposableStack,
  { noteIndex = {}, localItemIds = true }: LocalServerFixtureOptions = {},
) {
  const settingsLayer = layerTestSettings(
    {
      loadData: () => Promise.resolve(null),
      saveData: () => Promise.resolve(),
    },
    { definition },
  );
  const prefLayer = Layer.succeed(
    ZoteroPref,
    stubService<ZoteroPref["Service"]>("ZoteroPref", {
      get: (name: string) =>
        Effect.succeed(
          name === "zotlit.localToken" ? LOCAL_TOKEN : undefined,
        ),
      current: Effect.succeed<ZoteroPrefSnapshot>({
        state: "ready",
        prefs: new Map([["extensions.zotero.zotlit.localToken", LOCAL_TOKEN]]),
        resolvedProfileDir: null,
        profileDirOverride: null,
        dataDirOverride: null,
        dataDir: "/zotero",
        databasePath: "/zotero/zotero.sqlite",
        sourceId: null,
        acceptedSourceIds: ["a1b2c3d4"],
        baseAttachmentPath: null,
        httpPort: null,
      }),
    }),
  );
  const noteIndexLayer = Layer.succeed(
    NoteIndex,
    stubService<NoteIndex["Service"]>("NoteIndex", {
      whenIndexed: Effect.void,
      getIndexedItemKeys: Effect.succeed(["ABCD2345"]),
      ...noteIndex,
    }),
  );
  const pluginHostLayer = Layer.succeed(
    PluginHost,
    stubService<PluginHost["Service"]>("PluginHost", {
      version: PLUGIN_VERSION,
    }),
  );
  const librarySourceLayer = Layer.succeed(
    LibrarySource,
    stubService<LibrarySource["Service"]>("LibrarySource", {
      active: localItemIds ? "file" : "web-api",
    }),
  );
  const notifier = testNotifier();
  const runtime = buildRuntime(
    layerLocalServer.pipe(
      Layer.provideMerge(settingsLayer),
      Layer.provide(prefLayer),
      Layer.provide(noteIndexLayer),
      Layer.provide(notifier.layer),
      Layer.provide(pluginHostLayer),
      Layer.provide(librarySourceLayer),
    ),
    stack,
  );
  await runtime.context();
  const settings = runtime.runSync(PluginSettings);
  applySettings(settings, runtime, overrides);
  return {
    runtime,
    server: runtime.runSync(LocalServer),
    settings,
    notifier,
  };
}
