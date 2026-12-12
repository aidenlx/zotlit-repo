import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parse } from "yaml";

import { regex } from "@zotlit/config/regex";

export interface WorkspacePackage {
  readonly name: string;
  /** The folder of its package.json, relative to the workspace root. */
  readonly dir: string;
  /** Each workspace package that a dependency field of its package.json names. */
  readonly dependencies: readonly string[];
  /** It exports from src/obsidian/feature.ts a value made with the defineFeature of @zotlit/plugin-shell (packages/plugin-shell/AGENTS.md). */
  readonly feature: boolean;
}

interface Manifest {
  readonly name: string;
  readonly [field: string]: unknown;
}

const PLUGIN_SHELL = "@zotlit/plugin-shell";
const WORKSPACE_ALIAS = regex("^workspace:(?<name>@[^@/]+/[^@]+|[^@]+)@");
const LOCAL_PATH = /^(?:link|file):/u;

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
];

export function readWorkspacePackages(root: string): WorkspacePackage[] {
  const { packages = [] } = parse(
    readFileSync(join(root, "pnpm-workspace.yaml"), "utf8"),
  ) as { packages?: string[] };
  const manifests = packages
    .flatMap((pattern) => globSync(`${pattern}/package.json`, { cwd: root }))
    .map((file) => ({
      dir: dirname(join(root, file)),
      manifest: JSON.parse(readFileSync(join(root, file), "utf8")) as Manifest,
    }));
  const names = new Set(manifests.map(({ manifest }) => manifest.name));
  const nameAt = new Map(
    manifests.map(({ dir, manifest }) => [dir, manifest.name]),
  );
  // A dependency names a workspace package by its key, by a workspace: alias or by a link: or file: path.
  const target = (dir: string, key: string, spec: string) =>
    WORKSPACE_ALIAS.exec(spec)?.groups?.name ??
    (LOCAL_PATH.test(spec)
      ? nameAt.get(resolve(dir, spec.replace(LOCAL_PATH, "")))
      : key);
  return manifests.map(({ dir, manifest }) => {
    const dependencies = [
      ...new Set(
        DEPENDENCY_FIELDS.flatMap((field) =>
          Object.entries(
            (manifest[field] as Record<string, string> | undefined) ?? {},
          ).map(([key, spec]) => target(dir, key, spec)),
        ),
      ),
    ].filter((name): name is string => name !== undefined && names.has(name));
    return {
      name: manifest.name,
      dir: relative(root, dir),
      dependencies,
      feature:
        dependencies.includes(PLUGIN_SHELL) &&
        existsSync(join(dir, "src/obsidian/feature.ts")),
    };
  });
}

const LIBRARY_VIEW_IMPORTERS = new Set(["@zotlit/obsidian", "@zotlit/e2e"]);

function refusal(
  from: WorkspacePackage,
  to: WorkspacePackage,
): string | undefined {
  if (from.name === "@zotlit/zotero-compat" && to.name !== "@zotlit/config")
    return "@zotlit/zotero-compat depends on no ZotLit package other than @zotlit/config: it is the standalone record of the values that the Zotero client computes, and the importer of @zotlit/db/replica calls it.";
  if (from.name === "@zotlit/annotations" && to.feature)
    return "The annotations feature imports no other feature. Take the capability as a port that the host fills, as AnnotationNoteActions (src/obsidian/annot-view/note-actions.ts) does.";
  if (
    to.name === "@zotlit/library-view" &&
    !LIBRARY_VIEW_IMPORTERS.has(from.name)
  )
    return "Only the host (@zotlit/obsidian) and @zotlit/e2e import the Library View, which builds on the other features (docs/adr/0093-the-query-views-and-the-library-view-are-two-layered-packages-and-the-app-is-a-host.md). Give the capability a port that the host fills.";
  if (from.name === "@zotlit/citations" && to.name === "@zotlit/notes")
    return "The citations reach the notes feature only through the ports CitationTemplate, CitekeyNoteActions and ProfileStyles, which the host fills (docs/adr/0091-the-citations-are-one-layered-package.md). Add a member to a port.";
  return undefined;
}

/** Each dependency of a workspace package that the package graph refuses, with its reason. */
export function packageEdgeErrors(
  packages: readonly WorkspacePackage[],
): string[] {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]));
  return packages.flatMap((from) =>
    from.dependencies.flatMap((name) => {
      const to = byName.get(name);
      const reason = to && refusal(from, to);
      return reason
        ? [`${from.dir}/package.json names ${name}. ${reason}`]
        : [];
    }),
  );
}
