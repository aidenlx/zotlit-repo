import { defineConfig } from "oxlint";

import baseConfig, { nodeAllowed } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  // Test support, which runs in Node.
  overrides: [nodeAllowed(["**/*"])],
});
