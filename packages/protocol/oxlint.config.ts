import { defineConfig } from "oxlint";

import baseConfig from "@zotlit/config/oxlint";
import { secretAtSource } from "@zotlit/config/oxlint-secrets";

export default defineConfig({
  extends: [baseConfig],
  overrides: [
    secretAtSource,
    {
      // The parse functions are the synchronous parse API that the protocol handlers of the feature packages take; they throw on a bad link.
      files: ["src/url.ts"],
      rules: { "effecttsgo/schema-sync": "off" },
    },
  ],
});
