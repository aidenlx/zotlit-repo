import { defineConfig } from "oxlint";

import baseConfig from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  // The ZotLit Cloud contract, copied as written (provenance.json).
  ignorePatterns: ["zotlit-cloud/**"],
});
