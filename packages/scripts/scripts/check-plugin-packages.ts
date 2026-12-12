#!/usr/bin/env node
import type { PublishedPluginName } from "#shell/plugins";
import { globSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { parse } from "yaml";

import { packageEdgeErrors, readWorkspacePackages } from "#package-edges";
import { packageExportFailures } from "#package-exports";
import { getWorkspaceRoot } from "#package-roots";
import { configIncludes, stylesheetSources } from "#plugin-package-lists";
import { pluginPackages, reviewedPluginPackages } from "#plugin-packages";
import { readConfig } from "#read-config";
import { PUBLISHED_PLUGINS } from "#shell/plugins";

type HostName = Exclude<PublishedPluginName, "resources">;

const HOSTS = {
  desktop: { stylesheet: "src/zt-main.css", reviewTask: "//#review:plugin" },
  reader: { stylesheet: "src/main.css", reviewTask: "//#review:reader" },
} as const satisfies Record<
  HostName,
  { stylesheet: string; reviewTask: string }
>;

const root = await getWorkspaceRoot(import.meta.dirname);
const turbo = readConfig(join(root, "turbo.json")) as {
  tasks: Record<string, { inputs?: string[] }>;
};
const errors = [
  ...packageExportFailures(root),
  ...packageEdgeErrors(readWorkspacePackages(root)),
];

for (const name of Object.keys(HOSTS) as HostName[]) {
  const host = join(root, PUBLISHED_PLUGINS[name].app);
  const { stylesheet, reviewTask } = HOSTS[name];
  const sourcesOf = (packages: readonly { root: string }[]) =>
    packages.map(({ root: dir }) => `${relative(root, dir)}/src`);
  const styled = sourcesOf(pluginPackages(host));
  const reviewed = sourcesOf(reviewedPluginPackages(host));

  const compare = (
    where: string,
    sources: readonly string[],
    listed: readonly string[],
  ) => {
    const missing = sources.filter((source) => !listed.includes(source));
    const extra = listed.filter((source) => !sources.includes(source));
    if (missing.length > 0)
      errors.push(`${where} misses ${missing.join(", ")}`);
    if (extra.length > 0)
      errors.push(
        `${where} names ${extra.join(", ")}, which the host does not bundle`,
      );
  };

  const stylesheetPath = join(host, stylesheet);
  const cssSources = (await stylesheetSources(stylesheetPath))
    .map((path) => relative(root, path))
    .filter((path) => path.startsWith("packages/"));
  compare(relative(root, stylesheetPath), styled, cssSources);

  const inputs = turbo.tasks[reviewTask]?.inputs ?? [];
  const reviewSources = inputs
    .filter(
      (input) => input.startsWith("packages/") && input.endsWith("/src/**"),
    )
    .map((input) => input.slice(0, -"/**".length));
  compare(`turbo.json ${reviewTask} inputs`, reviewed, reviewSources);
  for (const source of reviewed) {
    const tsconfig = source.replace(/\/src$/, "/tsconfig*.json");
    if (!inputs.includes(tsconfig))
      errors.push(`turbo.json ${reviewTask} inputs miss ${tsconfig}`);
  }

  const reviewTsconfig = join(host, "tsconfig.review.json");
  const reviewIncludes = configIncludes(reviewTsconfig)
    .map((path) => relative(root, path))
    .filter((path) => path.startsWith("packages/"));
  compare(relative(root, reviewTsconfig), reviewed, reviewIncludes);
}

// The Library View is a leaf: a feature package that imported it would close a cycle through the Query Views (ADR 0093).
const LIBRARY_VIEW = "@zotlit/library-view";
const libraryViewImporters = new Set([
  ...(Object.keys(HOSTS) as HostName[]).map(
    (name) => PUBLISHED_PLUGINS[name].app,
  ),
  // The journeys drive the Library View in a host.
  "packages/e2e",
]);
const { packages: workspaces } = parse(
  readFileSync(join(root, "pnpm-workspace.yaml"), "utf8"),
) as { packages: readonly string[] };
for (const manifest of workspaces.flatMap((pattern) =>
  globSync(`${pattern}/package.json`, { cwd: root }),
)) {
  const workspace = dirname(manifest);
  const pkg = JSON.parse(readFileSync(join(root, manifest), "utf8")) as Partial<
    Record<string, Partial<Record<string, string>>>
  >;
  const lists = [
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ].some((field) => pkg[field]?.[LIBRARY_VIEW] !== undefined);
  if (lists && !libraryViewImporters.has(workspace))
    errors.push(
      `${manifest} lists ${LIBRARY_VIEW}. Only a host composes the Library View; move the code that this package needs into the package that owns it, such as @zotlit/query-views or @zotlit/plugin-services.`,
    );
}

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  process.exit(1);
}
