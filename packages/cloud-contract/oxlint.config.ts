import { defineConfig } from "oxlint";

import { PACKAGE_IGNORE_PATTERNS } from "@zotlit/config/lint-ignores";
import baseConfig from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  ignorePatterns: [...PACKAGE_IGNORE_PATTERNS["packages/cloud-contract"]],
});
