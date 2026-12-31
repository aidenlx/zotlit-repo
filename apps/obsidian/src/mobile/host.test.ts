import { expect, it } from "@effect/vitest";
import { Context, Deferred, Effect, Layer, Option } from "effect";
import type {
  App,
  PluginManifest,
  PluginSettingTab,
  WorkspaceLeaf,
} from "obsidian";
import { Events } from "obsidian";
import { afterEach, beforeEach, vi } from "vitest";

import {
  layerCloudFiles,
  layerNoCloudFiles,
} from "@zotlit/account/obsidian/cloud-files.ts";
import { accountOn } from "@zotlit/account/obsidian/feature.ts";
import { AnnotationRepository } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { CitationIndex } from "@zotlit/citations/obsidian/citation-index/service.ts";
import { CitationStyles } from "@zotlit/citations/obsidian/pandoc/citation-styles.ts";
import { REFERENCES_VIEW_TYPE } from "@zotlit/citations/obsidian/references/view.tsx";
import { ZOTLIT_MARK_ICON } from "@zotlit/library-view/core/library/icon.ts";
import { LIBRARY_VIEW_TYPE } from "@zotlit/library-view/obsidian/library/view.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import { ViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { FileSync } from "@zotlit/plugin-services/obsidian/attachment-file/file-sync.ts";
import {
  featureServices,
  pluginRegistrations,
  serviceOrder,
} from "@zotlit/plugin-shell/obsidian/compose.ts";
import type {
  Feature,
  FeatureContext,
  ServiceGroup,
  ShellPluginInstance,
} from "@zotlit/plugin-shell/obsidian/feature.ts";
import { shellProvided } from "@zotlit/plugin-shell/obsidian/feature.ts";
import { runFeatureHooks } from "@zotlit/plugin-shell/obsidian/runtime.ts";
import { QUERY_FILE_EXTENSION } from "@zotlit/query-views/core/query-view/query-file.ts";
import { QueryService } from "@zotlit/query-views/obsidian/item-query/service.ts";
import { QUERY_FILE_VIEW_TYPE } from "@zotlit/query-views/obsidian/query-view/file-view.ts";
import {
  SEARCH_VIEW_ICON,
  SEARCH_VIEW_TYPE,
} from "@zotlit/query-views/obsidian/search-view/view.tsx";

import { mobileHostBase } from "./__fixtures__/host-base.ts";
import { mobileFeatures } from "./features.ts";
import { mobileHost } from "./host.ts";

import { stubBrowserWindow } from "#__fixtures__/browser-window.ts";

const base = mobileHostBase(mobileFeatures);

class LogoParser {
  parseFromString() {
    return { documentElement: { querySelectorAll: () => [] } };
  }
}

let open: ReturnType<typeof stubBrowserWindow>["open"];
beforeEach(() => {
  ({ open } = stubBrowserWindow());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const NOTE_CHANGE_COMMANDS = new Set([
  "update-note",
  "update-notes",
  "update-note-metadata",
  "update-all-notes",
  "overwrite-note",
  "reimport-note",
  "switch-literature-note-profile",
  "import-child-notes",
  "import-all-notes",
]);

const layerOf = <I>(
  tag: Context.Key<I, unknown>,
): Layer.Layer<I, never, ObsidianApp | Notifier> => {
  const groups = mobileFeatures
    .flatMap(({ services }): readonly ServiceGroup[] => services)
    .filter(({ provides }) => provides.includes(tag));
  expect(groups).toHaveLength(1);
  return groups[0]!.layer as Layer.Layer<I>;
};

it("orders a Node-free host's services after the library reads they use", () => {
  const order = serviceOrder(mobileFeatures);
  const reads = order.indexOf("ZoteroReads");
  expect(reads).toBeGreaterThanOrEqual(0);
  expect(order.indexOf("AnnotationRepository")).toBeGreaterThan(reads);
});

it("orders the PDF annotation editor after the vault-on-disk stand-in", () => {
  const order = serviceOrder(mobileFeatures);
  const standIn = order.indexOf("VaultDisk");
  expect(standIn).toBeGreaterThanOrEqual(0);
  expect(order.indexOf("PdfAnnotationEditor")).toBeGreaterThan(standIn);
});

it.effect(
  "builds a Node-free host from the platform, every feature's Obsidian value and the Mobile stand-ins",
  () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(featureServices(mobileFeatures, base));
      expect(context.mapUnsafe.has(AnnotationRepository.key)).toBe(true);
      expect(context.mapUnsafe.has(CitationIndex.key)).toBe(true);
      expect(context.mapUnsafe.has(Template.key)).toBe(true);
      expect(context.mapUnsafe.has(TargetOpener.key)).toBe(true);
      expect(context.mapUnsafe.has(QueryService.key)).toBe(true);
    }).pipe(Effect.scoped),
);

it.effect.each([
  [false, ["zotero-storage", "webdav"], "zotero-storage"],
  [true, ["zotero-storage", "zotlit-cloud", "webdav"], "zotlit-cloud"],
] as const)(
  "with the account on and ZotLit Cloud files %s, offers the file sources %j and reads My Library from %s",
  ([cloudFiles, offered, myLibrary]) =>
    Effect.gen(function* () {
      const replaced: readonly Feature[] = mobileFeatures.map((feature) =>
        feature.name === "account"
          ? accountOn("beta", {
              cloudFiles: cloudFiles ? layerCloudFiles : layerNoCloudFiles,
            })
          : feature,
      );
      const features = replaced as typeof mobileFeatures;
      const context = yield* Layer.build(
        featureServices(features, mobileHostBase(features)),
      );
      const fileSync = Context.get(context, FileSync);
      const resolution = yield* fileSync.resolve("my-library");
      expect({
        offered: fileSync.offered.map(({ id }) => id),
        myLibrary: resolution.kind === "source" ? resolution.source.id : null,
      }).toEqual({ offered, myLibrary });
    }).pipe(Effect.scoped),
);

it.effect(
  "answers Open on an attachment of a group library, which reads from Zotero storage, with the need of an API key and the item on zotero.org in the browser",
  () => {
    const notifier = testNotifier();
    return Effect.gen(function* () {
      const context = yield* Layer.build(
        featureServices(
          mobileFeatures,
          mobileHostBase(mobileFeatures, notifier),
        ),
      );
      const opener = Context.get(context, TargetOpener);
      yield* opener.open(
        {
          kind: "annotation",
          attachmentKey: "LINKURL2g7",
          annotationKey: "FDRFQ7C2g7",
          pageIndex: 1,
          pageLabel: "2",
        },
        false,
      );
      expect(open).not.toHaveBeenCalled();
      const notice = noticeContentOf(notifier.notices.at(-1)?.messages[0]);

      expect(notice.actions).toHaveLength(1);
      notice.actions?.[0]?.run();
      expect(open).toHaveBeenCalledWith(
        "https://www.zotero.org/groups/7/items/LINKURL2",
      );
    }).pipe(Effect.scoped);
  },
);

it.effect("opens the Library View for Show in Library, with no notice", () => {
  const notifier = testNotifier();
  const opened: unknown[] = [];
  const leaf = stubService<WorkspaceLeaf>("WorkspaceLeaf", {
    view: stubService<WorkspaceLeaf["view"]>("View", {}),
    setViewState: async (state) => {
      opened.push(state);
    },
  });
  const app = stubService<App>("App", {
    workspace: Object.assign(new Events() as App["workspace"], {
      getLeavesOfType: () => [],
      getLeaf: () => leaf,
      revealLeaf: async () => {},
    }),
  });
  return Effect.gen(function* () {
    const context = yield* Layer.build(
      layerOf(ShowInLibrary).pipe(
        Layer.provide([Layer.succeed(ObsidianApp, app), notifier.layer]),
      ),
    );
    yield* Context.get(context, ShowInLibrary).show("ABCD2345");
    expect(opened).toEqual([{ type: LIBRARY_VIEW_TYPE, active: true }]);
    expect(notifier.notices).toEqual([]);
  }).pipe(Effect.scoped);
});

it.effect(
  "starts the commands, views, protocol handlers and setting tab of the Mobile host on its services",
  () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(
        pluginRegistrations(mobileHost).pipe(
          Layer.provideMerge(featureServices(mobileFeatures, base)),
        ),
      );
      expect(context.mapUnsafe.has(ViewRegistry.key)).toBe(true);
      expect(context.mapUnsafe.has(AnnotationRepository.key)).toBe(true);
    }).pipe(Effect.scoped),
);

it.effect(
  "formats with Pandoc's default style and the chosen language when a synced vault names a Zotero style",
  () =>
    Effect.gen(function* () {
      const styles = yield* CitationStyles;
      const style = yield* styles.resolve({
        styleId: "http://www.zotero.org/styles/apa",
        locale: "zh-CN",
      });
      expect(style).toEqual({ kind: "default", locale: "zh-CN" });
    }).pipe(Effect.provide(layerOf(CitationStyles).pipe(Layer.provide(base)))),
);

it.effect("offers no choice of a citation style", () =>
  Effect.gen(function* () {
    const { choose } = yield* CitationStyles;
    expect(choose).toEqual(Option.none());
  }).pipe(Effect.provide(layerOf(CitationStyles).pipe(Layer.provide(base)))),
);

it("runs the features' handles and start-up hooks of the Mobile host on its started graph", async () => {
  vi.stubGlobal("DOMParser", LogoParser);
  await using stack = new AsyncDisposableStack();
  const runtime = buildRuntime(
    pluginRegistrations(mobileHost).pipe(
      Layer.provideMerge(featureServices(mobileFeatures, base)),
    ),
    stack,
  );
  await runtime.context();
  const bridge = effectBridge(runtime);
  const handles = new Map<unknown, unknown>();
  const commands: string[] = [];
  const ribbons: string[] = [];
  const views: string[] = [];
  const extensions: string[] = [];
  const blocks: string[] = [];
  const embeds: string[] = [];
  const editorSuggests: unknown[] = [];
  const app = stubService<App>("App", {
    embedRegistry: stubService<NonNullable<App["embedRegistry"]>>(
      "EmbedRegistry",
      {
        registerExtension: (extension) => {
          embeds.push(extension);
        },
        unregisterExtension: () => {},
        isExtensionRegistered: () => false,
      },
    ),
    metadataCache: new Events() as App["metadataCache"],
    workspace: Object.assign(new Events() as App["workspace"], {
      onLayoutReady: (callback: () => void) => callback(),
      iterateAllLeaves: () => {},
      layoutReady: true,
    }),
  });
  const plugin = stubService<ShellPluginInstance>("ShellPluginInstance", {
    app,
    addCommand: (command) => {
      commands.push(command.id);
      return command;
    },
    addRibbonIcon: (icon) => {
      ribbons.push(icon);
      return stubService<HTMLElement>("RibbonIcon", {});
    },
    registerEditorSuggest: (suggest) => {
      editorSuggests.push(suggest);
    },
    registerEditorExtension: () => {},
    registerEvent: () => {},
    register: () => {},
    registerDomEvent: () => {},
    registerInterval: (id) => id,
    registerView: (type) => {
      views.push(type);
    },
    registerExtensions: (list) => {
      extensions.push(...list);
    },
    registerMarkdownCodeBlockProcessor: (language) => {
      blocks.push(language);
      return stubService("MarkdownPostProcessor", {});
    },
  });
  const context: FeatureContext = {
    plugin,
    app,
    manifest: stubService<PluginManifest>("PluginManifest", { id: "zotlit" }),
    stack,
    runtime,
    bridge,
    read: (effect) => runtime.runSync(shellProvided(effect)),
    handlesOf: (feature) => handles.get(feature) as never,
  };
  for (const feature of mobileHost.features)
    handles.set(feature, feature.handles(context));
  const menus = runFeatureHooks(mobileHost, context);
  expect(commands.length).toBeGreaterThan(0);
  expect(commands).toContain("insert-citation");
  expect(commands).toContain("open-library-view");
  expect(commands).toContain("note-quick-switcher");
  expect(commands).toContain("open-search-view");
  expect(commands).toContain("open-references-view");
  expect(
    commands.filter((id) => NOTE_CHANGE_COMMANDS.has(id)),
    "a phone updates one note and switches its profile, and only the desktop app replaces or batch-updates",
  ).toEqual([
    "update-note",
    "update-note-metadata",
    "switch-literature-note-profile",
  ]);
  expect(ribbons).toEqual([SEARCH_VIEW_ICON, ZOTLIT_MARK_ICON]);
  expect(editorSuggests).toHaveLength(1);
  expect(menus.fileMenu).toHaveLength(mobileHost.fileMenu.length);
  expect(menus.folderMenu).toHaveLength(mobileHost.folderMenu.length);
  expect(blocks).toEqual([QUERY_FILE_EXTENSION]);
  expect(views).toEqual([
    REFERENCES_VIEW_TYPE,
    QUERY_FILE_VIEW_TYPE,
    SEARCH_VIEW_TYPE,
    LIBRARY_VIEW_TYPE,
  ]);
  expect(extensions).toEqual([QUERY_FILE_EXTENSION]);
  expect(embeds).toEqual([QUERY_FILE_EXTENSION]);
});

it.effect(
  "gives a phone the settings rows that ask for help and report a bug",
  () =>
    Effect.gen(function* () {
      const shown = yield* Deferred.make<PluginSettingTab>();
      yield* Layer.build(
        pluginRegistrations(mobileHost).pipe(
          Layer.provideMerge(
            featureServices(
              mobileFeatures,
              mobileHostBase(mobileFeatures, testNotifier(), (tab) =>
                Deferred.doneUnsafe(shown, Effect.succeed(tab)),
              ),
            ),
          ),
        ),
      );
      const tab = yield* Deferred.await(shown);
      const rows = tab
        .getSettingDefinitions()
        .flatMap((item) => ("items" in item ? (item.items ?? []) : [item]))
        .map(({ id }) => id);
      expect(rows).toContain("settings_resources_help");
      expect(rows).toContain("settings_resources_bug_report");
    }).pipe(Effect.scoped),
);
