import tailwindcss from "@tailwindcss/vite";
import { resolve } from "node:path";
import { build } from "vite";
import { describe, expect, it } from "vitest";

import { resolveEnv, zoteroSandboxConfig } from "./vite-zotero-plugin.ts";

const packageRoot = resolve(import.meta.dirname, "..");

const bundle = {
  entry: "src/main.ts",
  iifeName: "main",
  fileName: "main.js",
  exports: [],
};

describe("the cloud line of the add-on build", () => {
  it("gives a release build no line, a development build the beta line, and any build the line that its caller names", () => {
    const lineOf = (mode: string, cloudLine?: string): unknown =>
      zoteroSandboxConfig("/", resolveEnv(mode, cloudLine), bundle).define
        ?.__CLOUD_LINE__;

    expect(lineOf("production")).toBe("null");
    expect(lineOf("development")).toBe('"beta"');
    expect(lineOf("production", "production")).toBe('"production"');
    expect(lineOf("development", "development")).toBe('"development"');
    expect(() => lineOf("production", "staging")).toThrow(/ZOTLIT_CLOUD_LINE/);
  });
});

describe("the cloud code in main.js", () => {
  const mainBundle = {
    entry: "src/main.ts",
    iifeName: "main",
    fileName: "main.js",
    exports: ["ZotLitZotero"],
  };
  const mainOf = async (cloudLine?: string): Promise<string> => {
    const config = zoteroSandboxConfig(
      packageRoot,
      resolveEnv("production", cloudLine),
      mainBundle,
    );
    const output = await build({
      ...config,
      logLevel: "silent",
      plugins: [tailwindcss()],
      build: { ...config.build, write: false },
    });
    const [result] = Array.isArray(output) ? output : [output];
    if (result === undefined || !("output" in result)) {
      throw new Error("no bundle");
    }
    return result.output
      .map((chunk) => ("code" in chunk ? chunk.code : ""))
      .join("");
  };

  it("is left out of a release build with no line and kept in a build with a line", async () => {
    const [none, production] = await Promise.all([
      mainOf(),
      mainOf("production"),
    ]);

    const cloudCode = [
      "zotlit-pane-sync-code-check",
      "/webdav_credentials",
      "r2.cloudflarestorage.com",
    ];
    expect(cloudCode.map((text) => none.includes(text))).toEqual([
      false,
      false,
      false,
    ]);
    expect(cloudCode.map((text) => production.includes(text))).toEqual([
      true,
      true,
      true,
    ]);
  }, 60_000);
});
