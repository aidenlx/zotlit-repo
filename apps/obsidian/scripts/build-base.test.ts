import { resolve } from "node:path";
import { build, normalizePath, parseSync, Visitor } from "vite";
import { describe, expect, it } from "vitest";

import { RUNTIMES } from "@zotlit/scripts/runtime-table";

import { PACK_PINS } from "./__fixtures__/pack-pins.ts";
import { pluginBuildBase } from "./build-base.ts";
import { fullContractIRPath } from "./contract-ir.ts";
import { webWorkerRoot } from "./web-worker.ts";

const SERIALIZE = resolve(
  import.meta.dirname,
  "../../../packages/db/src/template-data/serialize.ts",
);

const PLATFORM = resolve(
  import.meta.dirname,
  "../../../packages/plugin-services/src/obsidian/managed-binary/pack-platform.ts",
);

describe("pluginBuildBase", () => {
  it("makes the release build of the phone harness differ from the release build only in the Web API address override", () => {
    const release = pluginBuildBase("production", RUNTIMES.desktopRenderer);
    const harness = pluginBuildBase("production", RUNTIMES.desktopRenderer, {
      webApiUrlOverride: true,
    });
    expect(release.define.__WEB_API_URL_OVERRIDE__).toBe("false");
    expect({
      ...harness.define,
      __WEB_API_URL_OVERRIDE__: release.define.__WEB_API_URL_OVERRIDE__,
    }).toEqual(release.define);
    expect(harness.define["process.env.NODE_ENV"]).toBe('"production"');
    expect(harness.define.__DEV__).toBe("false");
    expect(harness.resolve).toEqual(release.resolve);
    expect(harness.external).toEqual(release.external);
    const names = (plugins: typeof release.rendererPlugins) =>
      plugins
        .flat()
        .map((plugin) =>
          typeof plugin === "object" && plugin !== null && "name" in plugin
            ? plugin.name
            : null,
        );
    expect(names(harness.rendererPlugins)).toEqual(
      names(release.rendererPlugins),
    );
  });

  it("gives a release build no cloud line, a development build the beta line, and any build the line that its caller names", () => {
    const lineOf = (mode: string, cloudLine?: string) =>
      pluginBuildBase(mode, RUNTIMES.desktopRenderer, { cloudLine }).define
        .__CLOUD_LINE__;

    expect(lineOf("production")).toBe("null");
    expect(lineOf("development")).toBe('"beta"');
    expect(lineOf("production", "production")).toBe('"production"');
    expect(lineOf("development", "development")).toBe('"development"');
    expect(() => lineOf("production", "staging")).toThrow(/ZOTLIT_CLOUD_LINE/);
  });

  it("offers ZotLit Cloud files in a development build only, whatever its cloud line", () => {
    const filesOf = (mode: string, cloudLine?: string) =>
      pluginBuildBase(mode, RUNTIMES.desktopRenderer, { cloudLine }).define
        .__CLOUD_FILES__;

    expect(filesOf("development")).toBe("true");
    expect(filesOf("production", "beta")).toBe("false");
    expect(filesOf("production")).toBe("false");
  });

  it("gives the Resource Pack platform the hash and version of each pin of the pack as the binary ZotLit accepts", async () => {
    const result = await build({
      configFile: false,
      logLevel: "silent",
      define: pluginBuildBase("production", RUNTIMES.desktopRenderer).define,
      build: {
        write: false,
        minify: false,
        lib: { entry: PLATFORM, formats: ["es"], fileName: () => "main.js" },
        rolldownOptions: { external: (id) => id !== PLATFORM },
      },
    });
    const [chunk] = (Array.isArray(result) ? result : [result]).flatMap(
      (output) =>
        "output" in output
          ? output.output.filter((item) => item.type === "chunk")
          : [],
    );
    const code = chunk!.code;
    const free: string[] = [];
    const strings: unknown[] = [];
    new Visitor({
      Identifier: (node) => {
        if (node.name.startsWith("__ACCEPTED")) free.push(node.name);
      },
      Literal: (node) => strings.push(node.value),
    }).visit(parseSync("main.js", code).program);
    expect(free).toEqual([]);
    expect(Object.keys(PACK_PINS)).toEqual(
      expect.arrayContaining(["pandoc-engine", "sqlite-engine"]),
    );
    for (const { version, sha256 } of Object.values(PACK_PINS)) {
      expect(strings).toContain(version);
      expect(strings).toContain(sha256);
    }
  });

  it.each([
    [
      "renderer",
      pluginBuildBase("production", RUNTIMES.desktopRenderer).resolve,
    ],
    ["Web Worker", webWorkerRoot("production", undefined).config.resolve],
  ])(
    "gives the template data serializer of the %s build the full contract IR that the template features read",
    async (_build, resolveConfig) => {
      const result = await build({
        configFile: false,
        logLevel: "silent",
        resolve: resolveConfig,
        build: {
          write: false,
          minify: false,
          lib: { entry: SERIALIZE, formats: ["es"], fileName: () => "main.js" },
          rolldownOptions: {
            external: (id) => id !== SERIALIZE && !id.endsWith(".json"),
          },
        },
      });
      const moduleIds = (Array.isArray(result) ? result : [result]).flatMap(
        (output) =>
          "output" in output
            ? output.output.flatMap((item) =>
                item.type === "chunk" ? item.moduleIds : [],
              )
            : [],
      );
      expect(moduleIds.filter((id) => id.endsWith(".json"))).toEqual([
        normalizePath(fullContractIRPath),
      ]);
    },
  );
});
