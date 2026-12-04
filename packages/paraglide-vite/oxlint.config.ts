import { defineConfig } from "oxlint";

import { nodeAllowed, nonEffectConfig } from "@zotlit/config/oxlint";

export default defineConfig({
  // A Vite plugin, which runs in Node at build time.
  overrides: [nodeAllowed(["**/*"])],
  extends: [nonEffectConfig],
});
