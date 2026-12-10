#!/usr/bin/env node
import type { ZoneName } from "#runtime-check";
import type { BuiltRoot } from "#shell/plugins";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import { getWorkspaceRoot } from "#package-roots";
import { MODULE_BOUNDARIES } from "#runtime-boundaries";
import { checkBoundary, checkRoot, checkZone } from "#runtime-check";
import { BUILT_ROOTS } from "#shell/plugins";

const CHECKED_ZONES: readonly ZoneName[] = [
  "worker",
  "host-free",
  "obsidian",
  "desktop",
];

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const roots = Object.groupBy(
  Object.values<BuiltRoot>(BUILT_ROOTS),
  ({ zone }) => zone,
);
const start = performance.now();
const boundaries = await Promise.all(
  MODULE_BOUNDARIES.map((boundary) => checkBoundary(workspaceRoot, boundary)),
);
const reports = await Promise.all([
  ...CHECKED_ZONES.map((zone) => checkZone(workspaceRoot, zone)),
  ...Object.entries(roots).map(([zone, rows]) =>
    checkRoot(
      workspaceRoot,
      zone as ZoneName,
      (rows ?? []).map(({ app, entry }) => join(app, entry)),
    ),
  ),
]);
const seconds = ((performance.now() - start) / 1000).toFixed(1);

const violations = [...reports, ...boundaries].flatMap(
  ({ violations }) => violations,
);
for (const { file, rule, chain } of violations) {
  console.error(`${file}\n  ${rule}\n  ${chain.join("\n  → ")}`);
}
const summary = [
  ...reports
    .slice(0, CHECKED_ZONES.length)
    .map(({ zone, files }) => `${zone} ${files} files`),
  ...reports
    .slice(CHECKED_ZONES.length)
    .map(({ zone, files }) => `${files} built root(s) in ${zone}`),
  ...boundaries.map(({ files }) => `${files} file(s) behind a module boundary`),
].join(", ");
if (violations.length > 0) {
  console.error(
    `check-runtime-zones: ${violations.length} violation(s) in ${summary} (${seconds} s). See docs/adr/0117-runtime-zones-are-checked-by-the-module-graph.md.`,
  );
  process.exitCode = 1;
} else {
  console.log(`check-runtime-zones: ${summary}, no violation (${seconds} s).`);
}
