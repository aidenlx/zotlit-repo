import type { BuiltRoot } from "#shell/plugins";
import type { ZoneName } from "#zotlit-check";

import { IGNORE_PATTERNS_FROM_ROOT } from "@zotlit/config/lint-ignores";
import {
  envLists,
  researchTextAdapters,
  researchTextExceptions,
  researchTextUi,
  secretAdapters,
  secretSinkFiles,
  secretSinks,
  secretTestFiles,
} from "@zotlit/config/secret-lists";

import { researchTextSink } from "#research-text-rule";
import { CONTENT_MAPPERS, MODULE_BOUNDARIES } from "#runtime-boundaries";
import { BUILT_ROOTS } from "#shell/plugins";
import { defineConfig } from "#zotlit-check";

const credentials = [
  "packages/scripts/lib/release/credentials.ts",
  "packages/scripts/lib/release/package-store.ts",
];

export default defineConfig({
  zones: ["worker", "host-free", "obsidian", "mobile", "desktop"],
  builtRoots: Object.entries(
    Object.groupBy(Object.values<BuiltRoot>(BUILT_ROOTS), ({ zone }) => zone),
  ).map(([zone, rows]) => ({
    zone: zone as ZoneName,
    files: (rows ?? []).map(({ app, entry }) => `${app}/${entry}`),
  })),
  boundaries: MODULE_BOUNDARIES,
  contentMappers: CONTENT_MAPPERS,
  ignore: IGNORE_PATTERNS_FROM_ROOT,
  rules: [
    researchTextSink({
      files: ["**/src/**/*.{ts,tsx}"],
      excludeFiles: [
        ...secretTestFiles,
        ...Object.keys(researchTextExceptions),
      ],
      excludeUnbundled: researchTextUi,
    }),
  ],
  secrets: [
    {
      files: ["**/src/**/*.{ts,tsx}", "apps/zotero/scripts/**/*.{ts,tsx}"],
      excludeFiles: secretTestFiles,
      "secret-at-source": {
        allowedFiles: [...secretAdapters, ...researchTextAdapters],
        ...envLists,
      },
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
