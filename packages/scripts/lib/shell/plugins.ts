import type { Runtime } from "#runtime-table";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { RELEASE_REPOSITORY } from "@zotlit/config/repositories";
import type { ZoneName } from "@zotlit/config/runtime-zones";
import { parsePackPins } from "@zotlit/resource-pack/pins.ts";
import { treeBuild } from "@zotlit/search-tokenizer/libraries.ts";
import { packPins } from "@zotlit/search-tokenizer/pack-pins.ts";

import type { ContainerProfile, PluginProfile } from "./profiles.ts";
import { bundledPlugin, containerPlugin } from "./profiles.ts";
import {
  pinsOf,
  readZotLitPackEntries,
  zotlitPackEntriesDir,
} from "./zotlit-pack-entries.ts";

import { checkPack } from "#pack-gate";
import { RUNTIMES } from "#runtime-table";

export interface PublishedPlugin {
  readonly profile: PluginProfile;
  readonly app: string;
  /** For a pack that holds the Pack Entries of another app: that app. */
  readonly hostApp?: string;
  readonly bundlePackage: string;
  readonly repository: string;
  readonly versions: string;
  readonly readme: string;
  readonly giscus: boolean;
  readonly changelog?: string;
  readonly budget: PluginBudget;
  readonly runtime: Runtime;
  readonly moduleLevelRuntime?: Runtime;
  readonly developmentOnly?: readonly string[];
  readonly utilityPrefix?: string;
}

export const OBSIDIAN_MODULE_ONLY: Runtime = {
  title: "the obsidian module alone",
  modules: ["obsidian"],
  conditions: RUNTIMES.mobileRenderer.conditions,
};

export interface PluginBudget {
  /** Only the maintainer raises a start-up budget, this one and the next. */
  readonly startupDailyMs?: number;
  readonly startupUpdateMs?: number;
  readonly onloadToUsableDailyMs?: number;
}

const tokenizerPins = (appPackage: unknown, appDir: string) =>
  packPins(appPackage, {
    tree: treeBuild({
      directory: join(
        appDir,
        "node_modules",
        "@zotlit",
        "search-tokenizer",
        "libraries",
      ),
    }),
  });

/** The pack that `hostApp` requires: it also holds the Pack Entries of the build of `hostApp`. A pack container outside the workspace, as in a test, holds none. */
const requiredPack = (
  hostApp: string,
  packPins: ContainerProfile["packPins"],
): ContainerProfile => ({
  ...containerPlugin(packPins),
  checkMain: async (mainJs, appPackage, appDir) => {
    const host = join(appDir, "..", "..", hostApp);
    return checkPack(mainJs, {
      ...packPins(appPackage, appDir),
      ...(existsSync(join(host, zotlitPackEntriesDir("production"))) &&
        pinsOf(await readZotLitPackEntries(host))),
    });
  },
});

export const PUBLISHED_PLUGINS = {
  desktop: {
    profile: bundledPlugin({
      resources: "template data JSON Schemas and the Item Query Schema",
    }),
    app: "apps/obsidian",
    utilityPrefix: "zt",
    bundlePackage: "@zotlit/obsidian-plugin",
    repository: RELEASE_REPOSITORY,
    versions: "versions.json",
    readme: "README.md",
    giscus: true,
    changelog: "https://zotlit.com/changelog/",
    budget: {
      startupDailyMs: 100,
      startupUpdateMs: 100,
      onloadToUsableDailyMs: 170,
    },
    runtime: RUNTIMES.desktopRenderer,
    moduleLevelRuntime: RUNTIMES.mobileRenderer,
    developmentOnly: [
      "run-replica-benchmark",
      "replicaBenchmark",
      "zotlit-development-replica-",
      "Run replica benchmark",
      "ctl/manifest",
      "mobile-fixture-setup.json",
      "zotlit-zotero-web-api-url",
      "zotlit-online-library-root",
      "zotlit-cloud-origins",
      "CloudFiles.offered",
      "A development build sends the online library requests",
    ],
  },
  reader: {
    profile: bundledPlugin(),
    app: "apps/reader",
    utilityPrefix: "zpr",
    bundlePackage: "@zotlit/reader-plugin",
    repository: "aidenlx/zotlit-reader",
    versions: "apps/reader/versions.json",
    readme: "apps/reader/README.md",
    giscus: false,
    budget: {
      startupDailyMs: 30,
      startupUpdateMs: 50,
      onloadToUsableDailyMs: 15,
    },
    runtime: OBSIDIAN_MODULE_ONLY,
  },
  resources: {
    profile: requiredPack("apps/obsidian", tokenizerPins),
    hostApp: "apps/obsidian",
    app: "apps/resources",
    bundlePackage: "@zotlit/resources-plugin",
    repository: "aidenlx/zotlit-resources",
    versions: "apps/resources/versions.json",
    readme: "apps/resources/README.md",
    giscus: false,
    budget: {},
    runtime: OBSIDIAN_MODULE_ONLY,
  },
  "reader-pack": {
    profile: requiredPack("apps/reader", parsePackPins),
    hostApp: "apps/reader",
    app: "apps/reader-pack",
    bundlePackage: "@zotlit/reader-pack-plugin",
    repository: "aidenlx/zotlit-reader-pack",
    versions: "apps/reader-pack/versions.json",
    readme: "apps/reader-pack/README.md",
    giscus: false,
    budget: {},
    runtime: OBSIDIAN_MODULE_ONLY,
  },
  pandoc: {
    profile: containerPlugin(parsePackPins),
    app: "apps/pandoc-pack",
    bundlePackage: "@zotlit/pandoc-pack-plugin",
    repository: "aidenlx/zotlit-pandoc",
    versions: "apps/pandoc-pack/versions.json",
    readme: "apps/pandoc-pack/README.md",
    giscus: false,
    budget: {},
    runtime: OBSIDIAN_MODULE_ONLY,
  },
} as const satisfies Record<string, PublishedPlugin>;

export type PublishedPluginName = keyof typeof PUBLISHED_PLUGINS;

export type PackPluginName = {
  [
    Name in PublishedPluginName
  ]: (typeof PUBLISHED_PLUGINS)[Name]["profile"] extends ContainerProfile
    ? Name
    : never;
}[PublishedPluginName];

export const BUNDLE_PACKAGE_DIR = "dist/package";

export interface BuiltRoot {
  readonly title: string;
  readonly app: string;
  readonly entry: string;
  readonly zone: ZoneName;
  readonly runtime: Runtime;
  /** The bundle of a check build, which no release holds. */
  readonly output?: string;
  readonly stylesheet?: string;
}

export const BUILT_ROOTS = {
  mobileHost: {
    title: "mobile host",
    app: "apps/obsidian",
    entry: "src/obsidian/mobile/body.ts",
    zone: "obsidian",
    runtime: RUNTIMES.mobileRenderer,
    output: "dist-mobile-check/main.js",
    stylesheet: "dist-mobile-check/styles.css",
  },
  floor: {
    title: "Mobile floor check",
    app: "packages/plugin-shell",
    entry: "src/obsidian/floor.ts",
    zone: "obsidian",
    runtime: RUNTIMES.mobileRenderer,
  },
  belowFloor: {
    title: "below-floor notice",
    app: "apps/obsidian",
    entry: "src/obsidian/below-floor.ts",
    zone: "obsidian",
    runtime: RUNTIMES.mobileRenderer,
  },
} as const satisfies Record<string, BuiltRoot>;
