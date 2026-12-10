#!/usr/bin/env node

import type { BundleReport } from "#bundle-gate";
import type { BuiltRoot, PublishedPlugin } from "#shell/plugins";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "zx";

import {
  bundleFile,
  checkBundle,
  checkBundleRuntime,
  checkResetLayer,
  checkSelectors,
  checkStyleSources,
  developmentOnlyFailures,
  STYLESHEET_ENTRIES,
} from "#bundle-gate";
import {
  missingObsidianRuntime,
  OBSIDIAN_RUNTIME_VERSION,
} from "#obsidian-runtime";
import { getWorkspaceRoot } from "#package-roots";
import { BUILT_ROOTS, PUBLISHED_PLUGINS } from "#shell/plugins";
import { measureStyleRecalc, recalcFailures } from "#style-recalc";
import { ELECTRON_MISSING, installedElectron } from "#test-electron";

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const plugins = Object.entries<PublishedPlugin>(PUBLISHED_PLUGINS).map(
  ([name, plugin]) => ({ name, plugin }),
);

await $({
  cwd: workspaceRoot,
  stdio: "inherit",
})`pnpm exec turbo run build build:mobile ${plugins.map(({ plugin }) => `--filter=./${plugin.app}`)} --concurrency=2`;

const builtRoots = Object.values<BuiltRoot>(BUILT_ROOTS);
const rootSheets = await Promise.all(
  builtRoots.flatMap(({ title, app, stylesheet }) =>
    stylesheet
      ? [
          readFile(join(workspaceRoot, app, stylesheet), "utf8").then(
            (css) => ({ title, name: `${app}/${stylesheet}`, css }),
          ),
        ]
      : [],
  ),
);

function testElectron(): string {
  const binary =
    process.env.ZOTLIT_TEST_ELECTRON_PATH ?? installedElectron(workspaceRoot);
  if (!binary || !existsSync(binary))
    throw new Error(`The style recalculation measure has ${ELECTRON_MISSING}`);
  return binary;
}

async function styleRecalcReport(): Promise<BundleReport> {
  const obsidianCss = join(
    workspaceRoot,
    `node_modules/.ob-rev-${OBSIDIAN_RUNTIME_VERSION}/app.css`,
  );
  if (!existsSync(obsidianCss))
    throw new Error(missingObsidianRuntime(obsidianCss));
  const sheets = [
    ...(await Promise.all(
      plugins
        .filter(({ plugin }) =>
          plugin.profile.builtFiles.includes("styles.css"),
        )
        .map(async ({ plugin }) => {
          const name = `${plugin.app}/dist/styles.css`;
          return {
            name,
            css: await readFile(join(workspaceRoot, name), "utf8"),
          };
        }),
    )),
    ...rootSheets,
  ];
  const measured = await measureStyleRecalc({
    electron: testElectron(),
    obsidianCss,
    sheets,
  });
  return {
    name: "Style recalculation after one insert, sheet on against off",
    lines: [...measured.sheets, measured.control].map(
      ({ name, onMs, offMs }) => `${name} ${(onMs / offMs).toFixed(2)}`,
    ),
    failures: recalcFailures(measured.sheets, measured.control),
  };
}

const reports = [
  ...(await Promise.all(
    plugins.map(({ name, plugin }) =>
      checkBundle(name, plugin, join(workspaceRoot, plugin.app)),
    ),
  )),
  ...(await Promise.all(
    builtRoots.flatMap(({ title, app, runtime, output }) =>
      output
        ? [
            bundleFile(join(workspaceRoot, app, output)).then((bundle) =>
              checkBundleRuntime(
                title,
                {
                  ...bundle,
                  developmentOnly: PUBLISHED_PLUGINS.desktop.developmentOnly,
                },
                runtime,
              ),
            ),
          ]
        : [],
    ),
  )),
];

for (const { title, name, css } of rootSheets)
  reports.push({
    name: `${title} stylesheet`,
    lines: [`${name} ${Buffer.byteLength(css).toLocaleString("en-US")} B`],
    failures: [...checkSelectors(name, css), ...checkResetLayer(name, css)],
  });
reports.push({
  name: "Tailwind sources",
  lines: STYLESHEET_ENTRIES.map(({ stylesheet }) => stylesheet),
  failures: (
    await Promise.all(
      STYLESHEET_ENTRIES.map(({ stylesheet, base }) =>
        checkStyleSources(workspaceRoot, stylesheet, base),
      ),
    )
  ).flat(),
});
reports.push(
  process.argv.includes("--no-style-recalc")
    ? {
        name: "Style recalculation",
        lines: [
          "not measured (--no-style-recalc): pnpm verify and the Nightly Test Run measure it",
        ],
        failures: [],
      }
    : await styleRecalcReport(),
);

const desktop = PUBLISHED_PLUGINS.desktop;
const packaged = await bundleFile(
  join(workspaceRoot, desktop.app, "dist/package/main.js"),
);
reports.push({
  name: "ZotLit packaged host",
  lines: ["checked development-only markers"],
  failures: developmentOnlyFailures(
    packaged.file,
    packaged.code,
    desktop.developmentOnly,
  ),
});

let failed = false;
for (const report of reports) {
  console.log(`${report.name}: ${report.lines.join("; ")}`);
  for (const failure of report.failures) {
    console.error(`  ✖ ${failure}`);
    failed = true;
  }
}
if (failed) process.exitCode = 1;
