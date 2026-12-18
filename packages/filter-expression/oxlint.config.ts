import { defineConfig } from "oxlint";

import { PACKAGE_IGNORE_PATTERNS } from "@zotlit/config/lint-ignores";
import { nonEffectConfig } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [nonEffectConfig],
  ignorePatterns: [...PACKAGE_IGNORE_PATTERNS["packages/filter-expression"]],
});
