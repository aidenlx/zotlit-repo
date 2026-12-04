import { defineConfig } from "oxlint";

import { nodeAllowed, nonEffectConfig } from "@zotlit/config/oxlint";

export default defineConfig({
  // The Electron test launcher, which runs in Node.
  overrides: [nodeAllowed(["**/*"])],
  extends: [nonEffectConfig],
});
