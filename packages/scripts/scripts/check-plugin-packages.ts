#!/usr/bin/env node
import { globSync } from "node:fs";
import { join, normalize, relative, sep } from "node:path";

import { packageEdgeErrors, readWorkspacePackages } from "#package-edges";
import { packageExportFailures } from "#package-exports";
import { getWorkspaceRoot } from "#package-roots";
import { stylesheetSources } from "#plugin-package-lists";
import { pluginPackages } from "#plugin-packages";
import { readConfig } from "#read-config";
import { PUBLISHED_PLUGINS } from "#shell/plugins";

const root = await getWorkspaceRoot(import.meta.dirname);
const packages = readWorkspacePackages(root);
const errors = [...packageExportFailures(root), ...packageEdgeErrors(packages)];

const host = join(root, PUBLISHED_PLUGINS.desktop.app);
const stylesheetPath = join(host, "src/zt-main.css");
const where = relative(root, stylesheetPath);
const bundled = pluginPackages(host).map(
  ({ root: dir }) => `${relative(root, dir)}/src`,
);
const listed = (await stylesheetSources(stylesheetPath))
  .map((path) => relative(root, path))
  .filter((path) => path.startsWith("packages/"));
const missing = bundled.filter((source) => !listed.includes(source));
const extra = listed.filter((source) => !bundled.includes(source));
if (missing.length > 0) errors.push(`${where} misses ${missing.join(", ")}`);
if (extra.length > 0)
  errors.push(
    `${where} names ${extra.join(", ")}, which the host does not bundle`,
  );

const LIBRARY_VIEW = "@zotlit/library-view";
const libraryViewImporters = new Set([
  PUBLISHED_PLUGINS.desktop.app,
  PUBLISHED_PLUGINS.reader.app,
  // The journeys drive the Library View in a host.
  "packages/e2e",
]);
for (const { dir: workspace, license, dependencies } of packages) {
  if (!license)
    errors.push(
      `${workspace}/package.json has no license field. Add the license that NOTICE gives the package, which is "AGPL-3.0-or-later" unless NOTICE names another.`,
    );
  for (const config of globSync(`${workspace}/tsconfig*.json`, { cwd: root })) {
    const { include = [], files = [] } = readConfig(join(root, config)) as {
      include?: string[];
      files?: string[];
    };
    for (const path of [...include, ...files]) {
      if (normalize(path) === ".." || normalize(path).startsWith(`..${sep}`))
        errors.push(
          `${config} reaches outside its package via ${path}. Expose declarations through package exports and use compilerOptions.types.`,
        );
    }
  }
  if (
    dependencies.includes(LIBRARY_VIEW) &&
    !libraryViewImporters.has(workspace)
  )
    errors.push(
      `${workspace}/package.json lists ${LIBRARY_VIEW}. Only a host composes the Library View, because the Library View imports the Query Views and a feature package that imports it can close a cycle; move the code that this package needs into the package that owns it, such as @zotlit/query-views or @zotlit/plugin-services.`,
    );
}

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  process.exit(1);
}
