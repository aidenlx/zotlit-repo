import { defineConfig } from "oxfmt";

import baseConfig from "./packages/config/oxfmt.base.ts";

export default defineConfig({
  ...baseConfig,
  ignorePatterns: [
    ...baseConfig.ignorePatterns,
    // Probes and drafts, which git ignores.
    ".scratch/**",
    // Generated Fixture Vaults and the prebuilt plugin that they install.
    "tests/fixture-vault-*/**",
    "packages/scripts/lib/fixture/vault-plugins/**",
    // Fixture Vault notes are test input that e2e cases read as written.
    "packages/scripts/lib/fixture/vault-pages/**",
    "packages/scripts/lib/fixture/graph-pages/**",
    // The scanner corpus is input that the scanner revision test hashes as written.
    "packages/citations/src/__fixtures__/citation-index/scanner-revision-corpus/**",
    // pdf.js, the pdf-structure port, the Zotero copies and the ZotLit Cloud contract are upstream (provenance.json).
    "packages/pdfjs-dist/**",
    "packages/pdfjs/dist/**",
    "packages/pdf-structure/src/vendor/*.js",
    "packages/zotero-types/zotero-schema/**",
    "packages/zotero-compat/zotero-client/**",
    "packages/cloud-contract/zotlit-cloud/**",
    "packages/notes/src/core/template-preview/samples/*.json",
  ],
});
