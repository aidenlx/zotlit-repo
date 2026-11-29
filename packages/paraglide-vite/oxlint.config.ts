import { defineConfig } from "oxlint";

import baseConfig, { nodeAllowed } from "@zotlit/config/oxlint";

export default defineConfig({
  overrides: [nodeAllowed(["**/*"])],
  extends: [baseConfig],
});
