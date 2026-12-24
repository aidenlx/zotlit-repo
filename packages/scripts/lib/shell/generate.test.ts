import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import { generateShell } from "./generate.ts";
import { PUBLISHED_PLUGINS } from "./plugins.ts";

import { getWorkspaceRoot } from "#package-roots";

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const scratch = await mkdtemp(join(tmpdir(), "zt-shell-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

const BUNDLE = "https://packages.example/bundle.tgz";

async function shell(version: string) {
  const outDir = join(scratch, version);
  await generateShell({
    plugin: "desktop",
    version,
    bundle: BUNDLE,
    outDir,
    workspaceRoot,
  });
  const read = (path: string) => readFile(join(outDir, path), "utf8");
  return {
    read,
    json: async (path: string) => JSON.parse(await read(path)),
  };
}

describe("generateShell", () => {
  it("takes the bundle package from the address of its release", async () => {
    const { json } = await shell("2.3.0-beta.0");
    const manifest = await json("package.json");
    expect(manifest.dependencies).toEqual({
      [PUBLISHED_PLUGINS.desktop.bundlePackage]: BUNDLE,
    });
    expect(manifest.scripts.build).toBe("node scripts/build.mjs");
    expect((await json("manifest.json")).version).toBe("2.3.0-beta.0");
  });

  it("records a stable version's minimum Obsidian version in versions.json", async () => {
    const { json } = await shell("9.9.9");
    const versions = await json("versions.json");
    const { minAppVersion } = await json("manifest.json");
    expect(versions["9.9.9"]).toBe(minAppVersion);
  });

  it("leaves a pre-release out of versions.json, which Obsidian reads for stable installs", async () => {
    const { json } = await shell("9.9.9-beta.0");
    expect(await json("versions.json")).not.toHaveProperty("9.9.9-beta.0");
  });

  it("points the README's images at the release tag of the source repository", async () => {
    const { read } = await shell("2.3.0");
    const readme = await read("README.md");
    expect(readme).not.toMatch(/(src|srcset)="assets\//);
    expect(readme).toContain(
      'src="https://raw.githubusercontent.com/aidenlx/zotlit-repo/2.3.0/assets/logo/',
    );
    expect(readme).toContain("## About this repository");
  });

  it("carries the issue gate and the forms that GitHub reads from the default branch", async () => {
    const { read } = await shell("2.3.0");
    for (const file of [
      ".github/ISSUE_TEMPLATE/config.yml",
      ".github/DISCUSSION_TEMPLATE/bug-reports.yml",
      ".github/DISCUSSION_TEMPLATE/ideas.yml",
      ".github/workflows/issue-triage-gate.yml",
    ])
      expect(await read(file)).toContain("zotlit.com");
  });

  it("has no version badge that reads the old source tree of the publish repository", async () => {
    const { read } = await shell("2.3.0");
    expect(await read("README.md")).not.toMatch(
      /zotlit(%2F|\/)main(%2F|\/)apps/,
    );
  });
});
