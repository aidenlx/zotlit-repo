import type { BuiltRoot } from "#shell/plugins";
import type { ZoneName } from "#zotlit-check";

import {
  envLists,
  secretAdapters,
  secretSinkFiles,
  secretSinks,
  secretTestFiles,
} from "@zotlit/config/secret-lists";

import { MODULE_BOUNDARIES } from "#runtime-boundaries";
import { BUILT_ROOTS } from "#shell/plugins";
import { defineConfig } from "#zotlit-check";

const credentials = ["packages/scripts/lib/release/credentials.ts"];

// One TypeScript program per set of compiler options reads the runtime zones
// (docs/adr/0117-runtime-zones-are-checked-by-the-module-graph.md), the module
// boundaries and the secret rules.
export default defineConfig({
  zones: ["worker", "host-free", "obsidian", "desktop"],
  builtRoots: Object.entries(
    Object.groupBy(Object.values<BuiltRoot>(BUILT_ROOTS), ({ zone }) => zone),
  ).map(([zone, rows]) => ({
    zone: zone as ZoneName,
    files: (rows ?? []).map(({ app, entry }) => `${app}/${entry}`),
  })),
  boundaries: MODULE_BOUNDARIES,
  // The ignorePatterns of the oxlint configs: built, generated, vendored and copied files.
  ignore: [
    "**/dist/**",
    "**/dist-dev/**",
    "**/dist-mobile/**",
    "**/build/**",
    "**/node_modules/**",
    ".agents/**",
    ".claude/**",
    ".scratch/**",
    "tests/fixture-vault-*/**",
    "packages/scripts/lib/fixture/vault-plugins/**",
    "packages/config/__fixtures__/effect-lint/**",
    "packages/pdfjs-dist/**",
    "packages/pdfjs/dist/**",
    "packages/cloud-contract/zotlit-cloud/**",
    "packages/filter-expression/src/generated/**",
    "packages/plugin-messages/generated/**",
    "packages/reader-messages/generated/**",
    "packages/zotero-compat/zotero-client/**",
  ],
  secrets: [
    {
      // Each package's source, so a new package has the rules from its first file.
      files: ["**/src/**/*.{ts,tsx}", "apps/zotero/scripts/**/*.{ts,tsx}"],
      excludeFiles: secretTestFiles,
      "secret-at-source": { use: secretAdapters, ...envLists },
      "secret-sink": { use: secretSinkFiles, ...secretSinks },
    },
    {
      // The scripts that release hold its credentials. The `token` of desktop-slot.ts is a lock owner, not a secret.
      files: ["packages/scripts/{scripts,lib/release,lib/shell}/**/*.ts"],
      excludeFiles: secretTestFiles,
      "secret-at-source": { use: credentials, ...envLists },
      "secret-sink": { use: credentials, ...secretSinks },
    },
    {
      // The journeys drive a test vault with secrets that the test makes, and
      // the stand-in of ZotLit Cloud makes each secret that it holds.
      files: ["packages/e2e/src/**", "packages/cloud-testing/src/**"],
      "secret-at-source": "off",
      "secret-sink": "off",
    },
  ],
});
