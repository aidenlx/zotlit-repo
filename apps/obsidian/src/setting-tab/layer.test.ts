// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import type {
  App,
  Plugin,
  PluginManifest,
  SettingDefinitionItem,
} from "obsidian";

import { PandocEngine } from "@zotlit/citations/obsidian/pandoc/service.ts";
import { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import {
  fixedLoad,
  layerBuiltGraph,
} from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import {
  makeGraphBuilt,
  startAfterGraph,
} from "@zotlit/plugin-kernel/graph-built.ts";
import type {
  DeferredOutcome,
  GraphBuilt,
} from "@zotlit/plugin-kernel/graph-built.ts";
import { LocalServer } from "@zotlit/plugin-services/core/local-server/service.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import { AttachmentImport } from "@zotlit/plugin-services/desktop/attachment-import/service.ts";
import { ItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import { LanguagePack } from "@zotlit/plugin-services/obsidian/language-pack/service.ts";
import type { LanguagePackSituation } from "@zotlit/plugin-services/obsidian/language-pack/service.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { layerSettingTab } from "@zotlit/plugin-shell/obsidian/setting-tab/layer.ts";
import type { SettingTabOrder } from "@zotlit/plugin-shell/obsidian/setting-tab/tab.ts";

import { unimplementedTabServices } from "./__fixtures__.ts";

import { countSleeps } from "#__fixtures__/sleeps.ts";
import { features } from "#features.ts";
import { host } from "#host.ts";
import { defaults } from "#obsidian/settings/schema.ts";

const OFFERED: LanguagePackSituation = {
  kind: "offered",
  pack: { fileName: "zh-CN.json", origin: "github.com/aidenlx/zotlit" },
};

const tabLayerWith = Effect.fnUntraced(function* (
  graph: Layer.Layer<GraphBuilt>,
  {
    order = host.settingTab,
    attachments = stubService<AttachmentImport["Service"]>("AttachmentImport", {
      ...fixedLoad({ state: "ready", value: [] }),
    }),
    drawn = () => {},
  }: {
    readonly order?: SettingTabOrder;
    readonly attachments?: AttachmentImport["Service"];
    readonly drawn?: (rows: readonly SettingDefinitionItem<string>[]) => void;
  } = {},
) {
  const settings = yield* SubscriptionRef.make<Settings>(defaults);
  const situation = yield* SubscriptionRef.make<LanguagePackSituation>({
    kind: "unavailable",
  });
  const rebuilds = { count: 0 };
  const added = { count: 0 };
  const listening = yield* SubscriptionRef.make({ settings: 0, situation: 0 });
  const listened = <A>(
    ref: SubscriptionRef.SubscriptionRef<A>,
    source: "settings" | "situation",
  ) =>
    Stream.suspend(() => {
      let first = true;
      return SubscriptionRef.changes(ref).pipe(
        Stream.tap(() => {
          if (!first) return Effect.void;
          first = false;
          return SubscriptionRef.update(listening, (count) => ({
            ...count,
            [source]: count[source] + 1,
          }));
        }),
      );
    });
  const subscribed = (expected: { settings: number; situation: number }) =>
    SubscriptionRef.changes(listening).pipe(
      Stream.filter(
        (count) =>
          count.settings >= expected.settings &&
          count.situation >= expected.situation,
      ),
      Stream.take(1),
      Stream.runDrain,
    );
  const plugin = stubService<Plugin>("Plugin", {
    app: stubService<App>("App", {}),
    manifest: stubService<PluginManifest>("PluginManifest", {}),
  });
  const quiet = { changes: Stream.empty };
  const services = Context.make(
    PluginHost,
    stubService<PluginHost["Service"]>("PluginHost", {
      version: "2.0.0",
      addSettingTab: (build) =>
        Effect.sync(() => {
          const tab = build(plugin);
          drawn(tab.getSettingDefinitions());
          added.count++;
          tab.update = () => {
            rebuilds.count++;
            drawn(tab.getSettingDefinitions());
          };
          return tab;
        }),
    }),
  ).pipe(
    Context.add(
      PluginSettings,
      stubService<PluginSettings["Service"]>("PluginSettings", {
        changes: listened(settings, "settings"),
      }),
    ),
    Context.add(
      LocalServer,
      stubService<LocalServer["Service"]>("LocalServer", {
        effectivePortChanges: Stream.empty,
      }),
    ),
    Context.add(Profile, stubService<Profile["Service"]>("Profile", quiet)),
    Context.add(
      Template,
      stubService<Template["Service"]>("Template", {
        compileEvents: Stream.empty,
      }),
    ),
    Context.add(
      PandocEngine,
      stubService<PandocEngine["Service"]>("PandocEngine", quiet),
    ),
    Context.add(
      ItemLookup,
      stubService<ItemLookup["Service"]>("ItemLookup", {
        stateChanges: Stream.empty,
      }),
    ),
    Context.add(
      LibraryScope,
      stubService<LibraryScope["Service"]>("LibraryScope", quiet),
    ),
    Context.add(AttachmentImport, attachments),
    Context.add(
      LanguagePack,
      stubService<LanguagePack["Service"]>("LanguagePack", {
        changes: listened(situation, "situation"),
      }),
    ),
  );
  yield* Layer.build(
    layerSettingTab(features, order).pipe(
      Layer.provide(testNotifier().layer),
      Layer.provide(
        Layer.mergeAll(
          unimplementedTabServices,
          Layer.succeedContext(services),
          graph,
        ),
      ),
    ),
  );
  return { situation, settings, rebuilds, added, subscribed };
});
const tabLayer = tabLayerWith(layerBuiltGraph);

type DrawnRow = { id?: string; name?: unknown; desc?: unknown };

function drawnRow(
  rows: readonly SettingDefinitionItem<string>[],
  id: string,
): (DrawnRow & { items?: DrawnRow[] }) | undefined {
  for (const row of rows) {
    if ("id" in row && row.id === id) return row;
    const found =
      "items" in row && row.items ? drawnRow(row.items, id) : undefined;
    if (found) return found;
  }
  return undefined;
}

it.effect(
  "adds the settings tab after the plugin has started, not while the graph builds",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const graph = makeGraphBuilt();
        const { added } = yield* tabLayerWith(graph.layer);
        yield* TestClock.withLive(Effect.sleep("10 millis"));
        expect(added.count).toBe(0);
        graph.settle();
        yield* TestClock.withLive(Effect.sleep("10 millis"));
        expect(added.count).toBe(1);
      }),
    ),
);

it.effect("adds the settings tab while one deferred load never ends", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const graph = makeGraphBuilt();
      yield* startAfterGraph(Effect.never).pipe(Effect.provide(graph.layer));
      const { added } = yield* tabLayerWith(graph.layer);
      graph.settle();
      yield* TestClock.withLive(Effect.sleep("10 millis"));
      expect(added.count).toBe(1);
    }),
  ),
);

it.effect(
  "adds the tab before the approved folders are read, and draws them when they arrive",
  () =>
    Effect.gen(function* () {
      const folders = yield* SubscriptionRef.make<
        DeferredOutcome<readonly string[]>
      >({ state: "running" });
      const rows =
        yield* Queue.unbounded<readonly SettingDefinitionItem<string>[]>();
      const graph = makeGraphBuilt();
      yield* tabLayerWith(graph.layer, {
        order: { top: [], pages: ["attachments"] },
        attachments: stubService<AttachmentImport["Service"]>(
          "AttachmentImport",
          {
            outcome: SubscriptionRef.get(folders),
            changes: SubscriptionRef.changes(folders),
          },
        ),
        drawn: (items) => {
          Queue.offerUnsafe(rows, items);
        },
      });
      graph.settle();
      const first = yield* Queue.take(rows);
      expect(drawnRow(first, "settings_attachment_approved_status")?.desc).toBe(
        "Loading…",
      );

      yield* SubscriptionRef.set(folders, {
        state: "ready",
        value: ["/approved"],
      });
      const next = yield* Effect.raceFirst(
        Queue.take(rows),
        Effect.forever(TestClock.adjust("50 millis")),
      );
      expect(
        drawnRow(next, "settings_attachment_approved_status"),
      ).toBeUndefined();
      expect(
        drawnRow(next, "settings_attachment_approved_list")?.items?.map(
          (row) => row.name,
        ),
      ).toEqual(["/approved"]);
    }),
);

it.effect(
  "rebuilds once for a reminder flag flip and a Language Pack change inside one settle window",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const armed = yield* countSleeps;
        const { settings, situation, rebuilds, subscribed } = yield* tabLayer;
        yield* subscribed({ settings: 2, situation: 1 });

        yield* SubscriptionRef.update(settings, (current) => ({
          ...current,
          "release.migration-pending": !current["release.migration-pending"],
        }));
        yield* armed(1);
        yield* TestClock.adjust("20 millis");
        yield* SubscriptionRef.set(situation, OFFERED);
        yield* TestClock.adjust("49 millis");
        expect(rebuilds.count).toBe(0);

        yield* TestClock.adjust("1 millis");
        expect(rebuilds.count).toBe(1);
        yield* TestClock.adjust("1 second");
        expect(rebuilds.count).toBe(1);
      }),
    ),
);

it.effect(
  "rebuilds once for reminder flag flips inside one settle window, and not for other settings",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const armed = yield* countSleeps;
        const { settings, rebuilds, subscribed } = yield* tabLayer;
        yield* subscribed({ settings: 2, situation: 1 });
        const flip = (
          key: "release.migration-pending" | "note.template-conversion-pending",
        ) =>
          SubscriptionRef.update(settings, (current) => ({
            ...current,
            [key]: current[key] !== true,
          }));

        yield* SubscriptionRef.update(settings, (current) => ({
          ...current,
          "log.to-file": !current["log.to-file"],
        }));
        yield* TestClock.adjust("1 second");
        expect(rebuilds.count).toBe(0);

        yield* flip("release.migration-pending");
        yield* armed(1);
        yield* TestClock.adjust("10 millis");
        yield* flip("note.template-conversion-pending");
        yield* TestClock.adjust("10 millis");
        yield* flip("release.migration-pending");
        yield* TestClock.adjust("49 millis");
        expect(rebuilds.count).toBe(0);

        yield* TestClock.adjust("1 millis");
        expect(rebuilds.count).toBe(1);
        yield* TestClock.adjust("1 second");
        expect(rebuilds.count).toBe(1);
      }),
    ),
);
