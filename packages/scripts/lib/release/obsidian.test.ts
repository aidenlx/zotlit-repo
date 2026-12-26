import type { PublishedPluginName } from "#shell/plugins";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ObsidianPublish } from "./obsidian.ts";
import { publishObsidian, pushShell } from "./obsidian.ts";
import type { ShellCommit } from "./publish-repo.ts";

import { BUNDLE_PACKAGE_DIR, PUBLISHED_PLUGINS } from "#shell/plugins";

let workDir: string;
beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "obsidian-publish-"));
});
afterEach(() => rm(workDir, { recursive: true, force: true }));

const unreached = () => {
  throw new Error("The release went on after the build.");
};

function publish(
  plugin: PublishedPluginName,
  version: string,
  build: ObsidianPublish["build"],
) {
  return publishObsidian({
    workspaceRoot: workDir,
    plugin,
    version,
    sourceCommit: "0".repeat(40),
    sourceTag: version,
    workDir,
    build,
    bundleUrl: "http://127.0.0.1:1",
    storeBundle: unreached,
    publishRepo: { gitDir: workDir, remote: workDir },
    pushShell: unreached,
    waitForRelease: unreached,
    sourceTags: { get: unreached, push: unreached },
    say: () => {},
  });
}

async function buildEnvOf(plugin: PublishedPluginName, version: string) {
  let env: Parameters<ObsidianPublish["build"]>[0] | undefined;
  await expect(
    publish(plugin, version, async (given) => {
      env = given;
      throw new Error("stop after the build");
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

describe("the bundle gate of an Obsidian plugin release", () => {
  it("refuses a build whose bundle holds a development-only marker, before it packs", async () => {
    const version = "2.3.0-beta.1";
    const app = join(workDir, PUBLISHED_PLUGINS.desktop.app);
    await expect(
      publish("desktop", version, async () => {
        await mkdir(join(app, BUNDLE_PACKAGE_DIR), { recursive: true });
        await writeFile(join(app, "package.json"), "{}");
        await writeFile(join(app, "dist/main.js"), '"CloudFiles.offered";');
        await writeFile(join(app, "dist/styles.css"), "");
        await writeFile(
          join(app, BUNDLE_PACKAGE_DIR, "package.json"),
          JSON.stringify({
            name: PUBLISHED_PLUGINS.desktop.bundlePackage,
            version,
          }),
        );
        await writeFile(join(app, BUNDLE_PACKAGE_DIR, "main.js"), "");
      }),
    ).rejects.toThrow(
      'main.js holds "CloudFiles.offered", which only a development build may hold',
    );
  });
});

describe("the push of a shell commit", () => {
  async function pushed(shell: Partial<ShellCommit>) {
    const did: string[] = [];
    await pushShell({
      shell: {
        state: "ready",
        commit: "c",
        branch: "main",
        tag: "2.3.0",
        parents: [],
        base: "b",
        movesMain: false,
        branchWaits: true,
        tagWaits: false,
        ...shell,
      },
      pushShell: async (_, refs) => void did.push(refs),
      waitForRelease: async (tag) => void did.push(`wait ${tag}`),
      step: () => {},
      say: () => {},
    });
    return did;
  }

  it("moves main to a stable version after its release is public", async () => {
    expect(await pushed({})).toEqual(["tag", "wait 2.3.0", "branch"]);
  });

  it("finishes a run that stopped between the tag and main", async () => {
    expect(await pushed({ state: "tagged" })).toEqual(["wait 2.3.0", "branch"]);
  });

  it("pushes a beta in one step, and a finished release not at all", async () => {
    expect(await pushed({ branch: "beta", branchWaits: false })).toEqual([
      "all",
    ]);
    expect(await pushed({ state: "released", branchWaits: false })).toEqual([]);
  });
});
