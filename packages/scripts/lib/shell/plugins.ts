import type { ReleaseLine } from "#release/lines";
import type { Runtime } from "#runtime-table";

import { RELEASE_REPOSITORY } from "@zotlit/config/repositories";
import type { ZoneName } from "@zotlit/config/runtime-zones";

import type { PluginProfile } from "./profiles.ts";
import { bundledPlugin, CONTAINER_PLUGIN } from "./profiles.ts";

import { RUNTIMES } from "#runtime-table";

export interface PublishedPlugin {
  readonly profile: PluginProfile;
  readonly app: string;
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
}

export const OBSIDIAN_MODULE_ONLY: Runtime = {
  title: "the obsidian module alone",
  modules: ["obsidian"],
  conditions: RUNTIMES.mobileRenderer.conditions,
};

export interface PluginBudget {
  readonly mainJsBytes: Readonly<Record<ReleaseLine, number>>;
  readonly stylesCssBytes: number;
  /** Only the maintainer raises a start-up budget, this one and the next. */
  readonly startupDailyMs?: number;
  readonly startupUpdateMs?: number;
}

export const PUBLISHED_PLUGINS = {
  desktop: {
    profile: bundledPlugin({
      resources:
        "Language Packs, template data JSON Schemas, and the Item Query Schema",
    }),
    app: "apps/obsidian",
    bundlePackage: "@zotlit/obsidian-plugin",
    repository: RELEASE_REPOSITORY,
    versions: "versions.json",
    readme: "README.md",
    giscus: true,
    changelog: "https://zotlit.com/changelog/",
    budget: {
      mainJsBytes: { beta: 7_150_000, stable: 7_080_000 },
      stylesCssBytes: 150_000,
      startupDailyMs: 100,
      startupUpdateMs: 100,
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
    profile: bundledPlugin({ resources: "Language Packs" }),
    app: "apps/reader",
    bundlePackage: "@zotlit/reader-plugin",
    repository: "aidenlx/zotlit-reader",
    versions: "apps/reader/versions.json",
    readme: "apps/reader/README.md",
    giscus: false,
    budget: {
      mainJsBytes: { beta: 1_820_000, stable: 1_820_000 },
      stylesCssBytes: 300_000,
      startupDailyMs: 30,
      startupUpdateMs: 50,
    },
    runtime: OBSIDIAN_MODULE_ONLY,
  },
  resources: {
    profile: CONTAINER_PLUGIN,
    app: "apps/resources",
    bundlePackage: "@zotlit/resources-plugin",
    repository: "aidenlx/zotlit-resources",
    versions: "apps/resources/versions.json",
    readme: "apps/resources/README.md",
    giscus: false,
    budget: {
      mainJsBytes: { beta: 24_300_000, stable: 24_300_000 },
      stylesCssBytes: 0,
    },
    runtime: OBSIDIAN_MODULE_ONLY,
  },
} as const satisfies Record<string, PublishedPlugin>;

export type PublishedPluginName = keyof typeof PUBLISHED_PLUGINS;

export const BUNDLE_PACKAGE_DIR = "dist/package";

export interface BuiltRoot {
  readonly title: string;
  readonly app: string;
  readonly entry: string;
  readonly zone: ZoneName;
  readonly runtime: Runtime;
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
    output: "dist-mobile/main.js",
    stylesheet: "dist-mobile/styles.css",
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
