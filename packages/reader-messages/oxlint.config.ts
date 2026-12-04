import { defineConfig } from "oxlint";

import { nonEffectConfig } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [nonEffectConfig],
  // Generated from messages/*.json.
  ignorePatterns: ["generated/**"],
});
