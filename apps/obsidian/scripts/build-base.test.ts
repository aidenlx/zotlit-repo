import { resolve } from "node:path";
import { build, parseSync, Visitor } from "vite";
import { describe, expect, it } from "vitest";

import { RUNTIMES } from "@zotlit/scripts/runtime-table";

import { PACK_PINS } from "./__fixtures__/pack-pins.ts";
import { pluginBuildBase } from "./build-base.ts";

const PLATFORM = resolve(
  import.meta.dirname,
  "../../../packages/plugin-services/src/obsidian/managed-binary/pack-platform.ts",
);

describe("pluginBuildBase", () => {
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
});
