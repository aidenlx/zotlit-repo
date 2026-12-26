import preact from "@preact/preset-vite";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { mergeConfig } from "vite";

import { defineConfig as defineTestConfig } from "@zotlit/config/vitest";
import { effectEntry } from "@zotlit/plugin-kernel/vite";

const obsidianMock: string = fileURLToPath(
  new URL("./src/__mocks__/obsidian.ts", import.meta.url),
);

export const obsidianSetupFile: string = fileURLToPath(
  new URL("./vitest.setup.js", import.meta.url),
);

export function packageSource(packageJson: string): string {
  return fileURLToPath(new URL("./src/", packageJson));
}

interface Manifest {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

const REACT = ["react", "react-dom"];

const readManifest = (folder: string): Manifest =>
  JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as Manifest;

function installedFolder(from: string, name: string): string | undefined {
  for (let folder = from; ; folder = dirname(folder)) {
    const candidate = join(folder, "node_modules", name);
    if (existsSync(join(candidate, "package.json")))
      return realpathSync(candidate);
    if (dirname(folder) === folder) return undefined;
  }
}

const needsReact = ({
  dependencies = {},
  peerDependencies = {},
  peerDependenciesMeta = {},
}: Manifest): boolean =>
  REACT.some(
    (name) =>
      name in dependencies ||
      (name in peerDependencies && !peerDependenciesMeta[name]?.optional),
  );

interface Dependency {
  readonly name: string;
  readonly folder: string;
  readonly manifest: Manifest;
  readonly workspace: boolean;
}

function testDependencies(packageRoot: string): Dependency[] {
  const found = new Map<string, Dependency>();
  const visit = (from: string, names: readonly string[]): void => {
    for (const name of names) {
      if (REACT.includes(name)) continue;
      const folder = installedFolder(from, name);
      if (folder === undefined || folder === packageRoot || found.has(folder))
        continue;
      const manifest = readManifest(folder);
      const workspace = !folder.split(sep).includes("node_modules");
      if (!workspace && !needsReact(manifest)) continue;
      found.set(folder, { name, folder, manifest, workspace });
      visit(folder, Object.keys(manifest.dependencies ?? {}));
    }
  };
  const { dependencies = {}, devDependencies = {} } = readManifest(packageRoot);
  visit(packageRoot, Object.keys({ ...dependencies, ...devDependencies }));
  return [...found.values()];
}

/** The installed packages that import React, among the dependencies of the package at `packageRoot`, of its workspace packages, and of those packages. A Vitest config with the Preact alias bundles them (`server.deps.inline`), so their `react` import lands on the alias and an external React copy cannot create a second component runtime. */
function reactDependents(dependencies: readonly Dependency[]): string[] {
  const names = dependencies.flatMap(({ name, workspace }) =>
    workspace ? [] : [name],
  );
  return [...new Set(names)].toSorted();
}

function pluginSources(
  packageRoot: string,
  dependencies: readonly Dependency[],
): string[] {
  return [
    join(packageRoot, "src"),
    join(packageRoot, "scripts"),
    ...dependencies
      .filter(
        ({ manifest, workspace }) =>
          workspace && "@zotlit/plugin-kernel" in (manifest.dependencies ?? {}),
      )
      .map(({ folder }) => join(folder, "src")),
  ];
}

type TestConfig = Awaited<ReturnType<ReturnType<typeof defineTestConfig>>>;

export interface ObsidianPackage {
  readonly packageRoot: string;
  readonly messages?: boolean;
}

export function defineConfig(
  { packageRoot, messages = true }: ObsidianPackage,
  config: TestConfig,
): ReturnType<typeof defineTestConfig> {
  const dependencies = testDependencies(packageRoot);
  const setup: TestConfig = {
    resolve: { alias: { obsidian: obsidianMock } },
    plugins: [
      effectEntry("renderer", {
        vitest: true,
        scopes: pluginSources(packageRoot, dependencies),
      }),
      preact(),
    ],
    test: {
      server: { deps: { inline: reactDependents(dependencies) } },
      setupFiles: [obsidianSetupFile],
      globalSetup: messages
        ? [
            fileURLToPath(
              import.meta.resolve("@zotlit/plugin-messages/vitest-setup"),
            ),
          ]
        : [],
    },
  };
  return defineTestConfig(mergeConfig(setup, config));
}
