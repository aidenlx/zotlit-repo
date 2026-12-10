import { defineConfig } from "oxlint";

import baseConfig from "@zotlit/config/oxlint";
import { secretAtSource } from "@zotlit/config/oxlint-secrets";

export default defineConfig({
  extends: [baseConfig],
  // The ZotLit Cloud contract, copied as written (provenance.json).
  ignorePatterns: ["zotlit-cloud/**"],
  overrides: [secretAtSource],
});
