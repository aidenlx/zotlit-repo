// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Context, Effect, FileSystem, Layer } from "effect";
import type { App } from "obsidian";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { layerTestSettings } from "@zotlit/plugin-services/__fixtures__/settings.ts";
import {
  fakeDevice,
  startOn,
} from "@zotlit/plugin-services/obsidian/language-pack/__fixtures__.ts";
import { LanguagePack } from "@zotlit/plugin-services/obsidian/language-pack/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { featureServices } from "@zotlit/plugin-shell/obsidian/compose.ts";
import { makeGraphBuilt } from "@zotlit/plugin-shell/obsidian/graph-built.ts";

import { host } from "./host.ts";

const vault = new MemoryVault();
vault.add("notes/a.md", "text");

const base = Layer.mergeAll(
  layerHost({ vault }),
  layerTestObsidianEnv(),
  testNotifier().layer,
  testPluginHost({ onViewCreated: () => Effect.succeed(false) }).layer,
  Layer.succeed(LanguagePack, stubService("LanguagePack", {})),
  makeGraphBuilt().layer,
  Layer.succeed(
    ObsidianApp,
    stubService<App>("App", {
      loadLocalStorage: () => null,
      saveLocalStorage: () => {},
    }),
  ),
  layerTestSettings(
    { loadData: async () => null, saveData: async () => {} },
    host.settings,
  ),
);

it.effect(
  "builds the Reader's services from its features over the shell base, with the log settings at their defaults and the file system over the vault",
  () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(featureServices(host.features, base));
      const fs = Context.get(context, FileSystem.FileSystem);
      const fileString = yield* fs.readFileString("notes/a.md");
      expect(fileString).toBe("text");
      const exists = yield* fs.exists("notes/a.md");
      expect(exists).toBe(true);
      const absentNoteExists = yield* fs.exists("notes/b.md");
      expect(absentNoteExists).toBe(false);
      const missing = yield* Effect.flip(fs.readFileString("notes/b.md"));
      expect(missing.reason._tag).toBe("NotFound");
      const settings = yield* Context.get(context, PluginSettings).current;
      expect(settings["log.to-file"]).toBe(false);
    }).pipe(Effect.scoped),
);

it.effect(
  "downloads the Reader's Language Packs from its own Resource Release and keeps them under its own namespace",
  () =>
    Effect.gen(function* () {
      const device = fakeDevice();
      const pack = yield* startOn(device, {
        language: "zh",
        pluginVersion: "0.1.0",
        identity: host.languagePack,
      });

      yield* pack.install;

      expect(device.requests).toEqual([
        "https://github.com/aidenlx/zotlit-reader/releases/download/res-0.1.0/zh-CN.json",
      ]);
      expect([...device.storage.keys()].sort()).toEqual([
        "zotlit-reader:i18n:consent:zh-CN",
        "zotlit-reader:i18n:pack:0.1.0:zh-CN",
      ]);
    }),
);
