import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const obsidianMock: string = fileURLToPath(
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

/** The installed packages that import React, among the dependencies of the package at `packageRoot`, of its workspace packages, and of those packages. A Vitest config with the Preact alias bundles them (`server.deps.inline`), so their `react` import lands on the alias and an external React copy cannot create a second component runtime. */
export function reactDependents(packageRoot: string): string[] {
  const found = new Set<string>();
  const visited = new Set<string>();
  const visit = (folder: string, names: readonly string[]): void => {
    if (visited.has(folder)) return;
    visited.add(folder);
    for (const name of names) {
      if (REACT.includes(name)) continue;
      const dependency = installedFolder(folder, name);
      if (dependency === undefined) continue;
      const manifest = readManifest(dependency);
      const workspace = !dependency.split(sep).includes("node_modules");
      if (workspace)
        visit(dependency, Object.keys(manifest.dependencies ?? {}));
      else if (needsReact(manifest)) {
        found.add(name);
        visit(dependency, Object.keys(manifest.dependencies ?? {}));
      }
    }
  };
  const root = readManifest(packageRoot);
  visit(packageRoot, [
    ...Object.keys(root.dependencies ?? {}),
    ...Object.keys(root.devDependencies ?? {}),
  ]);
  return [...found].toSorted();
}
