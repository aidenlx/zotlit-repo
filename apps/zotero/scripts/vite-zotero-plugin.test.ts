import { describe, expect, it } from "vitest";

import { resolveEnv, zoteroSandboxConfig } from "./vite-zotero-plugin.ts";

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
