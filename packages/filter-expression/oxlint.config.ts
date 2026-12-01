import { defineConfig } from "oxlint";

import baseConfig from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  // lezer-generator writes this code.
  ignorePatterns: ["src/generated/**"],
});
