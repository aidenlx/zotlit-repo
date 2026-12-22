#!/usr/bin/env node

import type { BundleReport } from "#bundle-gate";
import type { ReleaseLine } from "#release/lines";
import type {
  BuiltRoot,
  PublishedPlugin,
  PublishedPluginName,
} from "#shell/plugins";
import { existsSync } from "node:fs";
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
import {
  missingObsidianRuntime,
  OBSIDIAN_RUNTIME_VERSION,
} from "#obsidian-runtime";
import { getWorkspaceRoot } from "#package-roots";
import { cloudLineOf, RELEASE_LINES } from "#release/lines";
import { BUILT_ROOTS, PUBLISHED_PLUGINS } from "#shell/plugins";
import { measureStyleRecalc, recalcFailures } from "#style-recalc";
import { ELECTRON_MISSING, installedElectron } from "#test-electron";

const { styleRecalc } = await yargs(hideBin(process.argv))
  .scriptName("pnpm check:bundle")
  .usage(
    "$0 [--no-style-recalc]\n\nBuild each plugin for release and check its bundle size, runtime and styles.",
  )
  .option("style-recalc", {
    type: "boolean",
    default: true,
    describe:
      "measure the style recalculation; --no-style-recalc leaves it out",
  })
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
  const apps = new Set(bundles.map(({ plugin }) => plugin.app));
  await $({
    cwd: workspaceRoot,
    stdio: "inherit",
    env: { ...process.env, ZOTLIT_CLOUD_LINE: cloudLine ?? "" },
  })`pnpm exec turbo run build build:mobile ${[...apps].map((app) => `--filter=./${app}`)} --concurrency=2`;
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

function testElectron(): string {
  const binary = process.env.ZOTLIT_TEST_ELECTRON_PATH ?? installedElectron();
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
    ...(await rootSheets()),
  ];
  const measured = await measureStyleRecalc({
    electron: testElectron(),
    obsidianCss,
    sheets,
  });
  return {
    name: "Style recalculation, sheet on against off",
    lines: measured.flatMap(({ case: { what }, sheets: each, control }) =>
      [...each, control].map(
        ({ name, onMs, offMs }) =>
          `${name} after ${what} ${(onMs / offMs).toFixed(2)}`,
      ),
    ),
    failures: measured.flatMap(({ case: { what }, sheets: each, control }) =>
      recalcFailures(each, control, what),
    ),
  };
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
        lines: [
          `${name} ${Buffer.byteLength(css).toLocaleString("en-US")} B`,
          ...selectors.notes,
        ],
        failures: [...selectors.failures, ...checkResetLayer(name, css)],
      };
    }),
  ];
}

const reports: BundleReport[] = [];
for (const [cloudLine, bundles] of bundlesByCloudLine) {
  await build(cloudLine, bundles);
  reports.push(...(await cloudLineReports(cloudLine, bundles)));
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
reports.push(
  styleRecalc
    ? await styleRecalcReport()
    : {
        name: "Style recalculation",
        lines: [
          "not measured (--no-style-recalc): pnpm verify and the Nightly Test Run measure it",
        ],
        failures: [],
      },
);

let failed = false;
for (const report of reports) {
  console.log(`${report.name}: ${report.lines.join("; ")}`);
  for (const failure of report.failures) {
    console.error(`  ✖ ${failure}`);
    failed = true;
  }
}
if (failed) process.exitCode = 1;
