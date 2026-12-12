import type { PublishedPluginName } from "#shell/plugins";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ObsidianPublish } from "./obsidian.ts";
import { publishObsidian } from "./obsidian.ts";
import { Registry } from "./registry.ts";

let workDir: string;
beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "obsidian-publish-"));
});
afterEach(() => rm(workDir, { recursive: true, force: true }));

const unreached = () => {
  throw new Error("The release went on after the build.");
};

async function buildEnvOf(plugin: PublishedPluginName, version: string) {
  let env: Parameters<ObsidianPublish["build"]>[0] | undefined;
  await expect(
    publishObsidian({
      workspaceRoot: workDir,
      plugin,
      version,
      sourceCommit: "0".repeat(40),
      sourceTag: version,
      workDir,
      build: async (given) => {
        env = given;
        throw new Error("stop after the build");
      },
      registry: new Registry("http://127.0.0.1:1"),
      publishPackage: unreached,
      publishRepo: { gitDir: workDir, remote: workDir },
      pushShell: unreached,
      sourceTags: { get: unreached, push: unreached },
      say: () => {},
    }),
  ).rejects.toThrow("stop after the build");
  return env;
}

describe("the build of an Obsidian plugin release", () => {
  it.each([
    {
      plugin: "desktop",
      version: "2.3.0-beta.1",
      docs: "https://beta.zotlit.com",
      cloud: "beta",
    },
    {
      plugin: "desktop",
      version: "2.3.0",
      docs: "https://zotlit.com",
      cloud: "",
    },
    {
      plugin: "reader",
      version: "1.2.0-beta.1",
      docs: "https://beta.zotlit.com",
      cloud: "",
    },
    {
      plugin: "reader",
      version: "1.2.0",
      docs: "https://zotlit.com",
      cloud: "",
    },
  ] as const)(
    "gives the $plugin plugin $version the docs site $docs and the cloud line '$cloud'",
    async ({ plugin, version, docs, cloud }) => {
      expect(await buildEnvOf(plugin, version)).toEqual({
        DOCS_SITE_URL: docs,
        ZOTLIT_CLOUD_LINE: cloud,
      });
    },
  );
});
