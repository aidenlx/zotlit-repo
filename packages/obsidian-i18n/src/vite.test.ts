import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  ConfigPluginContext,
  MinimalPluginContextWithoutEnvironment,
  Plugin,
  ResolvedConfig,
  Rolldown,
  UserConfig,
} from "vite";
import { describe, expect, test } from "vitest";

import {
  addLocale,
  createFixtureProject,
  readPack,
  writeCatalog,
} from "./test-fixtures.ts";
import { obsidianI18n } from "./vite.ts";

describe("obsidianI18n", () => {
  test("generates at build start, watches project inputs, and excludes output", async () => {
    const projectPath = await createFixtureProject(
      {
        plugin_message: "Plugin",
        docs_message: "Docs",
        notice_pack_offer: "A pack is available.",
      },
      { prefix: "obsidian-i18n-vite-" },
    );
    const root = dirname(projectPath);
    const plugin = obsidianI18n({
      project: "project.inlang",
      output: "generated",
      excludeMessagePrefixes: ["docs_"],
      targetLocaleMessagePrefixes: ["notice_pack_"],
    });
    const configResult = await callConfig(plugin, {
      root,
      build: { watch: {} },
    });
    const watched: string[] = [];
    const warnings: string[] = [];

    await callConfigResolved(plugin, { root } as ResolvedConfig);
    await callBuildStart(plugin, {
      addWatchFile: (path: string) => watched.push(path),
      warn: (warning: string) => warnings.push(warning),
    });

    expect(configResult).toEqual({
      build: { watch: { exclude: [`${join(root, "generated")}/**`] } },
    });
    expect(watched).toEqual([
      join(root, "project.inlang", "settings.json"),
      join(root, "messages", "en.json"),
    ]);
    expect(warnings).toEqual([]);
    expect(
      await readFile(join(root, "generated", "runtime.ts"), "utf8"),
    ).toContain(
      "createLanguagePackRuntime(basePack, { targetLocaleMessages })",
    );

    await writeCatalog(join(root, "messages", "en.json"), {
      plugin_message: "Updated",
      docs_message: "Docs",
      notice_pack_offer: "A pack is available.",
    });
    await callBuildStart(plugin, {
      addWatchFile: () => {},
      warn: () => {},
    });
    const regenerated = await readPack(join(root, "generated", "en.json"));
    expect(regenerated.messages["plugin_message"]).toBe("Updated");
  });

  test("forwards compiler reports as Vite warnings", async () => {
    const projectPath = await createFixtureProject(
      { plugin_message: "Plugin", docs_message: "Docs" },
      { prefix: "obsidian-i18n-vite-" },
    );
    const root = dirname(projectPath);
    await addLocale(projectPath, "zh-CN", { docs_message: "文档" });
    const plugin = obsidianI18n({
      project: "project.inlang",
      output: "generated",
    });
    const warnings: string[] = [];
    await callConfigResolved(plugin, { root } as ResolvedConfig);

    await callBuildStart(plugin, {
      addWatchFile: () => {},
      warn: (warning: string) => warnings.push(warning),
    });

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(
      "1 untranslated message(s) fall back to the base locale: plugin_message",
    );
  });
});

async function callConfig(
  plugin: Plugin,
  config: UserConfig,
): Promise<UserConfig | null | void> {
  if (typeof plugin.config !== "function") {
    throw new Error("Expected a config hook");
  }
  return await plugin.config.call({} as ConfigPluginContext, config, {
    command: "build",
    mode: "development",
    isPreview: false,
    isSsrBuild: false,
  });
}

async function callConfigResolved(
  plugin: Plugin,
  config: ResolvedConfig,
): Promise<void> {
  if (typeof plugin.configResolved !== "function") {
    throw new Error("Expected a configResolved hook");
  }
  await plugin.configResolved.call(
    {} as MinimalPluginContextWithoutEnvironment,
    config,
  );
}

async function callBuildStart(
  plugin: Plugin,
  context: {
    addWatchFile(path: string): void;
    warn(warning: string): void;
  },
): Promise<void> {
  if (typeof plugin.buildStart !== "function") {
    throw new Error("Expected a buildStart hook");
  }
  await plugin.buildStart.call(
    context as never,
    {} as Rolldown.NormalizedInputOptions,
  );
}
