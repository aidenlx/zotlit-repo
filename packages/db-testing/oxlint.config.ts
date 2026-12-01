import { defineConfig } from "oxlint";

import { nodeAllowed, nonEffectConfig } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [nonEffectConfig],
  // Test support, which runs in Node.
  overrides: [nodeAllowed(["**/*"])],
});
