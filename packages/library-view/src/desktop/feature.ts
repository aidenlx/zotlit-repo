import { Effect, Layer, Option } from "effect";

import { TemplateMigrationPrompt } from "@zotlit/notes/desktop/template/migration.ts";
import { templateFailure } from "@zotlit/notes/obsidian/template/service.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { ViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import { GraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";
import { librarySync } from "@zotlit/plugin-services/obsidian/library-source/sync-action.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import {
  extendFeature,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";

import {
  openWelcomeView,
  registerWelcomeView,
} from "./library/welcome-register.ts";
import { locateZotero } from "./welcome/atoms.ts";
import { WelcomeBanner } from "./welcome/banner.tsx";
import { resourcesGroup } from "./welcome/settings-resources.ts";
import { createSetupActions } from "./welcome/setup-actions.ts";

import { libraryView as obsidianLibraryView } from "#obsidian/feature.ts";
import {
  LibraryViewHost,
  onlineRecovery,
} from "#obsidian/library/host-port.ts";
import { openLibraryView } from "#obsidian/library/register.ts";
import { layerRelease, Release } from "#obsidian/release/service.ts";

export const libraryView = extendFeature(obsidianLibraryView, {
  services: [
    serviceGroup(
      "LibraryViewHost",
      { provides: [LibraryViewHost], requires: [LibrarySource] },
      Layer.effect(
        LibraryViewHost,
        Effect.gen(function* () {
          const { app, manifest } = yield* PluginHost;
          const source = yield* LibrarySource;
          const sync = yield* librarySync;
          return LibraryViewHost.of({
            welcome: Option.some(
              ({ registry, run, el, searchLibrary }) =>
                new WelcomeBanner(
                  {
                    registry,
                    run,
                    source: source.active,
                    setupActions: createSetupActions({
                      app,
                      registry,
                      pluginId: manifest.id,
                    }),
                  },
                  { searchLibrary },
                  el,
                ),
            ),
            recovery:
              source.active === "web-api"
                ? onlineRecovery(source)
                : {
                    kind: "locate-zotero",
                    locate: locateZotero.pipe(
                      Effect.withSpan("LibraryViewHost.locate"),
                    ),
                  },
            onDevice: Option.none(),
            opens: Option.none(),
            sync,
          });
        }),
      ),
    ),
    serviceGroup(
      "Release",
      { provides: [Release] },
      Layer.unwrap(
        Effect.map(PluginHost, (host) =>
          layerRelease({
            version: host.version,
            openFirstScreen: async () => {
              await openLibraryView(host.app, { pane: "first-screen" });
            },
          }),
        ),
      ),
    ),
    serviceGroup(
      "TemplateMigrationPrompt",
      { provides: [TemplateMigrationPrompt] },
      Layer.unwrap(
        Effect.gen(function* () {
          const host = yield* PluginHost;
          const { started } = yield* GraphBuilt;
          return Layer.succeed(TemplateMigrationPrompt, {
            openPrompt: Effect.andThen(
              started,
              Effect.tryPromise({
                try: () => openWelcomeView(host.app),
                catch: templateFailure,
              }),
            ),
          });
        }),
      ),
    ),
  ],
  settingTab: {
    entries: {
      resources: (ctx) => [resourcesGroup(ctx)],
    },
  },
  handles: ({ read }) => ({ release: read(Release) }),
  onload: ({ plugin, read }) => {
    registerWelcomeView(plugin, { registry: read(ViewRegistry) });
  },
});
