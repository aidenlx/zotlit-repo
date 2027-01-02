import { defineConfig } from "oxfmt";

import baseConfig from "./oxfmt.base.ts";

export default defineConfig({
  ...baseConfig,
  ignorePatterns: [
    ...baseConfig.ignorePatterns,
    // Probes and drafts, which git ignores.
    ".scratch/**",
    // Generated Fixture Vaults.
    "tests/fixture-vault-*/**",
    // Fixture Vault notes are test input that e2e cases read as written.
    "packages/scripts/lib/fixture/vault-pages/**",
    "packages/scripts/lib/fixture/graph-pages/**",
    // The scanner corpus is input that the scanner revision test hashes as written.
    "packages/citations/src/__fixtures__/citation-index/scanner-revision-corpus/**",
    // generate:sample-items of @zotlit/scripts writes these files.
    "packages/notes/src/core/template-preview/samples/generated/*.json",
    // Vitest writes the OpenAPI snapshots of the protocol APIs.
    "packages/protocol/src/companion-api.openapi.json",
    "packages/protocol/src/obsidian-api.openapi.json",
  ],
});
