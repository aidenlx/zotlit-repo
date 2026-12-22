import type { BuiltRoot } from "#shell/plugins";
import type { ZoneName } from "#zotlit-check";

import { IGNORE_PATTERNS_FROM_ROOT } from "@zotlit/config/lint-ignores";
import {
  envLists,
  secretAdapters,
  secretSinkFiles,
  secretSinks,
  secretTestFiles,
} from "@zotlit/config/secret-lists";

import { CONTENT_MAPPERS, MODULE_BOUNDARIES } from "#runtime-boundaries";
import { BUILT_ROOTS } from "#shell/plugins";
import { defineConfig } from "#zotlit-check";

const credentials = ["packages/scripts/lib/release/credentials.ts"];

export default defineConfig({
  zones: ["worker", "host-free", "obsidian", "desktop"],
  builtRoots: Object.entries(
    Object.groupBy(Object.values<BuiltRoot>(BUILT_ROOTS), ({ zone }) => zone),
  ).map(([zone, rows]) => ({
    zone: zone as ZoneName,
    files: (rows ?? []).map(({ app, entry }) => `${app}/${entry}`),
  })),
  boundaries: MODULE_BOUNDARIES,
  contentMappers: CONTENT_MAPPERS,
  ignore: IGNORE_PATTERNS_FROM_ROOT,
  secrets: [
    {
      files: ["**/src/**/*.{ts,tsx}", "apps/zotero/scripts/**/*.{ts,tsx}"],
      excludeFiles: secretTestFiles,
      "secret-at-source": { allowedFiles: secretAdapters, ...envLists },
      "secret-sink": { allowedFiles: secretSinkFiles, ...secretSinks },
    },
    {
      files: ["packages/scripts/{scripts,lib/release,lib/shell}/**/*.ts"],
      excludeFiles: secretTestFiles,
      "secret-at-source": { allowedFiles: credentials, ...envLists },
      "secret-sink": { allowedFiles: credentials, ...secretSinks },
    },
    {
      files: ["packages/e2e/src/**", "packages/cloud-testing/src/**"],
      "secret-at-source": "off",
      "secret-sink": "off",
    },
  ],
});
