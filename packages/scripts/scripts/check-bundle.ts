#!/usr/bin/env node

import type { BundleReport } from "#bundle-gate";
import type { ReleaseLine } from "#release/lines";
import type {
  BuiltRoot,
  PublishedPlugin,
  PublishedPluginName,
} from "#shell/plugins";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";
import { $ } from "zx";

import {
  bundleFile,
  checkBundleRuntime,
  checkResetLayer,
  checkStyleSources,
  publishedBundleReports,
  readSelectors,
  STYLESHEET_ENTRIES,
} from "#bundle-gate";
import { installedPack, readsBack } from "#pack-gate";
import { getWorkspaceRoot } from "#package-roots";
import { cloudLineOf, PRODUCTS, RELEASE_LINES } from "#release/lines";
import { BUILT_ROOTS, PUBLISHED_PLUGINS } from "#shell/plugins";
import { pinsOf, readZotLitPackEntries } from "#shell/zotlit-pack-entries";

await yargs(hideBin(process.argv))
  .scriptName("pnpm check:bundle")
  .usage(
    "$0\n\nBuild each plugin for release and check its bundle runtime and styles.",
  )
  .strict()
  .demandCommand(0, 0)
  .version(false)
  .parse();
const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const plugins = Object.entries<PublishedPlugin>(PUBLISHED_PLUGINS).map(
  ([name, plugin]) => ({ name: name as PublishedPluginName, plugin }),
);
const builtRoots = Object.values<BuiltRoot>(BUILT_ROOTS);

type Bundle = (typeof plugins)[number] & {
  readonly line: ReleaseLine;
};

const bundlesByCloudLine = Map.groupBy(
  RELEASE_LINES.flatMap((line): Bundle[] =>
    plugins.map((each) => ({ ...each, line })),
  ),
  ({ name, line }) => cloudLineOf(name, line),
);

async function build(
  cloudLine: string | null,
  bundles: readonly Bundle[],
): Promise<void> {
  const apps = new Set([
    ...bundles.map(({ plugin }) => plugin.app),
    PRODUCTS.zotero.app,
  ]);
  await $({
    cwd: workspaceRoot,
    stdio: "inherit",
    env: { ...process.env, ZOTLIT_CLOUD_LINE: cloudLine ?? "" },
  })`pnpm exec turbo run build build:mobile-check ${[...apps].map((app) => `--filter=./${app}`)} --concurrency=2`;
}

function rootSheets() {
  return Promise.all(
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
}

async function cloudLineReports(
  cloudLine: string | null,
  bundles: readonly Bundle[],
): Promise<BundleReport[]> {
  const configuration = `cloud line ${cloudLine ?? "none"}`;
  return [
    ...(
      await Promise.all(
        bundles.map(({ name, plugin, line }) =>
          publishedBundleReports({
            name,
            plugin,
            appDir: join(workspaceRoot, plugin.app),
            line,
          }),
        ),
      )
    ).flat(),
    ...(await Promise.all(
      builtRoots.flatMap(({ title, app, runtime, output }) =>
        output
          ? [
              bundleFile(join(workspaceRoot, app, output)).then((bundle) =>
                checkBundleRuntime(
                  `${title}, ${configuration}`,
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
    ...(await rootSheets()).map(({ title, name, css }) => {
      const selectors = readSelectors(name, css);
      return {
        name: `${title} stylesheet, ${configuration}`,
        lines: selectors.notes,
        failures: [...selectors.failures, ...checkResetLayer(name, css)],
      };
    }),
  ];
}

/** A pack builds with no cloud line, and a build of its host app on each cloud line must find its worker scripts, Lua filter and Language Packs in that pack. */
async function entriesInPack(
  { app, hostApp }: { readonly app: string; readonly hostApp: string },
  cloudLine: string | null,
): Promise<BundleReport> {
  const pack = await readFile(
    join(workspaceRoot, app, "dist", "main.js"),
    "utf8",
  );
  const report = await readsBack(
    installedPack(pack),
    pinsOf(await readZotLitPackEntries(join(workspaceRoot, hostApp))),
  );
  return {
    name: `Pack Entries of ${hostApp} in ${app}, cloud line ${cloudLine ?? "none"}`,
    ...report,
  };
}

const reports: BundleReport[] = [];
for (const [cloudLine, bundles] of [...bundlesByCloudLine].toSorted(
  ([a], [b]) => Number(a !== null) - Number(b !== null),
)) {
  await build(cloudLine, bundles);
  reports.push(...(await cloudLineReports(cloudLine, bundles)));
  for (const { app, hostApp } of plugins.map(({ plugin }) => plugin))
    if (hostApp && bundles.some(({ plugin }) => plugin.app === hostApp))
      reports.push(await entriesInPack({ app, hostApp }, cloudLine));
}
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

let failed = false;
for (const report of reports) {
  console.log(`${report.name}: ${report.lines.join("; ")}`);
  for (const failure of report.failures) {
    console.error(`  ✖ ${failure}`);
    failed = true;
  }
}
if (failed) process.exitCode = 1;
