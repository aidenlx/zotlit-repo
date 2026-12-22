import { defineConfig } from "oxlint";

import { nodeAllowed, nonEffectConfig } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [nonEffectConfig],
  overrides: [nodeAllowed(["src/**"])],
});
