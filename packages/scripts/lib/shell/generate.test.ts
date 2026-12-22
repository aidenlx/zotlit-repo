import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

import { compareBuilds } from "./build-check.ts";
import { generateShell } from "./generate.ts";
import type { PublishedPluginName } from "./plugins.ts";
import { PUBLISHED_PLUGINS } from "./plugins.ts";

import { getWorkspaceRoot } from "#package-roots";

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const scratch = await mkdtemp(join(tmpdir(), "zt-shell-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

async function shell(version: string, plugin: PublishedPluginName = "desktop") {
  const outDir = join(scratch, plugin, version);
  await generateShell({ plugin, version, outDir, workspaceRoot });
  const read = (path: string) => readFile(join(outDir, path), "utf8");
  return {
    outDir,
    read,
    json: async (path: string) => {
      const data: unknown = JSON.parse(await read(path));
      return data;
    },
  };
}

function field(data: unknown, name: string): unknown {
  return typeof data === "object" && data !== null
    ? Reflect.get(data, name)
    : undefined;
}

describe("generateShell", () => {
  it("pins the bundle package to the plugin version, so the shell builds that release", async () => {
    const { json } = await shell("2.3.0-beta.0");
    const manifest = await json("package.json");
    expect(field(manifest, "dependencies")).toEqual({
      [PUBLISHED_PLUGINS.desktop.bundlePackage]: "2.3.0-beta.0",
    });
    expect(field(field(manifest, "scripts"), "build")).toBe(
      "node scripts/build.mjs",
    );
    expect(field(await json("manifest.json"), "version")).toBe("2.3.0-beta.0");
  });

  it("records a stable version's minimum Obsidian version in versions.json", async () => {
    const { json } = await shell("9.9.9");
    const versions = await json("versions.json");
    const minAppVersion = field(await json("manifest.json"), "minAppVersion");
    expect(field(versions, "9.9.9")).toBe(minAppVersion);
  });

  it("leaves a pre-release out of versions.json, which Obsidian reads for stable installs", async () => {
    const { json } = await shell("9.9.9-beta.0");
    expect(await json("versions.json")).not.toHaveProperty("9.9.9-beta.0");
  });

  it("points the README's images at the source repository, since the shell carries no assets", async () => {
    const { read } = await shell("2.3.0");
    const readme = await read("README.md");
    expect(readme).not.toMatch(/(?:src|srcset)="assets\//);
    expect(readme).toContain(
      'src="https://raw.githubusercontent.com/aidenlx/zotlit-repo/main/assets/logo/',
    );
    expect(readme).toContain("## About this repository");
  });

  it("names ZotLit's resources and changelog in ZotLit's release workflow", async () => {
    const { read } = await shell("2.3.0");
    const workflow = await read(".github/workflows/plugin-release.yml");
    expect(workflow).toContain(
      "Language Packs, template data JSON Schemas, and the Item Query Schema.",
    );
    expect(workflow).toContain("https://zotlit.com/changelog/");
  });

  it("builds the Reader's shell from the Reader's README, manifest and bundle package", async () => {
    const { read, json } = await shell("1.0.0-beta.0", "reader");
    const manifest = await json("manifest.json");
    expect(manifest).toMatchObject({
      id: "zotlit-reader",
      isDesktopOnly: false,
      version: "1.0.0-beta.0",
    });
    expect(field(await json("package.json"), "dependencies")).toEqual({
      "@zotlit/reader-plugin": "1.0.0-beta.0",
    });
    const readme = await read("README.md");
    expect(readme).toMatch(/^# ZotLit Reader\n/);
    expect(readme).toContain("## About this repository");
    const workflow = await read(".github/workflows/plugin-release.yml");
    expect(workflow).toContain(
      '"${{ steps.meta.outputs.resources }}"/* --clobber',
    );
    expect(workflow).toContain("Language Packs.");
    expect(workflow).not.toContain("Item Query Schema");
    expect(workflow).not.toContain("zotlit.com");
    await expect(read("giscus.json")).rejects.toThrow();
  });

  it("builds the Resource Pack's shell as a plain copy of the bundle package's main.js", async () => {
    const { outDir, read, json } = await shell("1.0.0-beta.0", "resources");
    expect(await json("manifest.json")).toMatchObject({
      id: "zotlit-resources",
      isDesktopOnly: false,
      version: "1.0.0-beta.0",
    });
    const manifest = await json("package.json");
    expect(field(manifest, "dependencies")).toEqual({
      "@zotlit/resources-plugin": "1.0.0-beta.0",
    });
    expect(field(manifest, "devDependencies")).toBeUndefined();
    expect(field(field(manifest, "scripts"), "build")).toBe(
      "node scripts/build.mjs",
    );
    const container = Buffer.from(
      "/*index*/\nmodule.exports = class {};\n/*\r\nAGFzbQ==\n*/\n//# sourceMappingURL=x",
    );
    const bundle = join(outDir, "node_modules/@zotlit/resources-plugin");
    await mkdir(bundle, { recursive: true });
    await writeFile(
      join(bundle, "package.json"),
      JSON.stringify({
        name: "@zotlit/resources-plugin",
        exports: { "./main.js": "./main.js" },
      }),
    );
    await writeFile(join(bundle, "main.js"), container);
    await promisify(execFile)(process.execPath, ["scripts/build.mjs"], {
      cwd: outDir,
    });
    const [built] = await compareBuilds(bundle, outDir, ["main.js"]);
    expect(built?.shell).toBe(
      createHash("sha256").update(container).digest("hex"),
    );
    expect(await read("pnpm-workspace.yaml")).not.toContain("rolldown");
    await expect(read("src/main.ts")).rejects.toThrow();
    await expect(read("tsconfig.json")).rejects.toThrow();
    expect(await read(".gitignore")).not.toContain("styles.css");

    const readme = await read("README.md");
    expect(readme).toMatch(/^# ZotLit Resource Pack\n/);
    expect(readme).toContain("## About this repository");
    expect(readme).not.toContain("Resource Release");
    expect(readme).not.toContain("styles.css");
  });

  it("runs one pinned Obsidian action in strict mode before each shell publishes, and gives the Resource Pack no Resource Release", async () => {
    const gates = new Set<string | undefined>();
    const withResourceRelease: string[] = [];
    for (const plugin of Object.keys(
      PUBLISHED_PLUGINS,
    ) as PublishedPluginName[]) {
      const workflow = await (
        await shell("1.0.0-beta.0", plugin)
      ).read(".github/workflows/plugin-release.yml");
      expect(workflow, plugin).not.toContain("@@");
      const { steps } = (
        parse(workflow) as {
          jobs: { release: { steps: { name?: string; uses?: string }[] } };
        }
      ).jobs.release;
      const gate = steps.findIndex(({ uses }) =>
        uses?.startsWith("obsidianmd/obsidian-workflows@"),
      );
      const publish = steps.findIndex(({ name }) => name === "Publish release");
      expect(
        steps[gate],
        `${plugin}: another key, such as if or continue-on-error, lets a release pass the gate`,
      ).toEqual({
        uses: expect.stringMatching(/@[0-9a-f]{40}$/) as string,
        with: { mode: "release", strict: true },
        env: { GITHUB_TOKEN: "${{ github.token }}" },
      });
      expect(publish, plugin).toBeGreaterThan(gate);
      expect(steps[publish], plugin).toMatchObject({
        run: expect.stringContaining("gh release edit") as string,
      });
      gates.add(steps[gate]?.uses);
      if (workflow.includes("res-")) withResourceRelease.push(plugin);
    }
    expect(gates.size).toBe(1);
    expect(withResourceRelease).toEqual(["desktop", "reader"]);
  });
});
