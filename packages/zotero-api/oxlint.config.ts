import { defineConfig } from "oxlint";

import baseConfig from "@zotlit/config/oxlint";
import { secretAtSource } from "@zotlit/config/oxlint-secrets";

export default defineConfig({
  extends: [baseConfig],
  overrides: [secretAtSource],
});
