import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { regex } from "@zotlit/config/regex";

import { runImageTag } from "./container-image.ts";

const versions = {
  platform: "linux/arm64",
  pnpm: "12.3.4",
  obsidian: "1.15.1",
  zotero: "10.0.1",
  betterBibtex: "a".repeat(64),
};
let root: string;
let context: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "run-image-"));
  context = join(root, "packages/e2e/container");
  mkdirSync(context, { recursive: true });
  mkdirSync(join(root, "packages/scripts/lib"), { recursive: true });
  writeFileSync(join(context, "Dockerfile"), "FROM node:26\n");
  writeFileSync(join(context, "entry.sh"), "exec pnpm e2e\n");
  writeFileSync(join(context, "zotero-first-start.ts"), "start();\n");
  for (const file of ["zotero-profile.ts", "errno.ts"])
    writeFileSync(join(root, "packages/scripts/lib", file), "export {};\n");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("Run Container image tag", () => {
  it("uses a stable tag for a given set of image inputs", () => {
    const tag = runImageTag(context, versions);
    expect(tag).toBe(runImageTag(context, { ...versions }));
    expect(tag).toMatch(regex("^zotlit-e2e:[0-9a-f]{16}$"));
  });

  it("changes when any image input changes", () => {
    const before = runImageTag(context, versions);
    for (const [input, value] of [
      ["platform", "linux/amd64"],
      ["pnpm", "12.3.5"],
      ["obsidian", "1.15.2"],
      ["zotero", "10.0.2"],
      ["betterBibtex", "b".repeat(64)],
    ] as const)
      expect(runImageTag(context, { ...versions, [input]: value })).not.toBe(
        before,
      );
    for (const [file, content] of [
      ["Dockerfile", "FROM node:27\n"],
      ["entry.sh", "exec pnpm e2e --project=desktop\n"],
      ["zotero-first-start.ts", "start(1);\n"],
      ["../../scripts/lib/zotero-profile.ts", "export const prefs = {};\n"],
      ["../../scripts/lib/errno.ts", "export const errno = 1;\n"],
    ] as const) {
      const unchanged = runImageTag(context, versions);
      writeFileSync(join(context, file), content);
      expect(runImageTag(context, versions)).not.toBe(unchanged);
    }
  });
});
