import { defineConfig } from "oxlint";

import baseConfig from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  overrides: [
    {
      // The parse functions are the synchronous parse API that the protocol handlers of the feature packages take; they throw on a bad link.
      files: ["src/url.ts"],
      rules: { "effecttsgo/schema-sync": "off" },
    },
  ],
});
