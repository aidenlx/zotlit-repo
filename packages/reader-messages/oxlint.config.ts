import { defineConfig } from "oxlint";

import baseConfig from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  // Generated from messages/*.json.
  ignorePatterns: ["generated/**"],
});
