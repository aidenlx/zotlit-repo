import { defineConfig } from "oxlint";

import baseConfig, { datePattern, valibotPattern } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  plugins: ["node"],
  overrides: [
    {
      // Codegen scripts read src/ by relative path; the @/ alias resolves only for the bundler.
      files: ["scripts/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          { patterns: [datePattern, valibotPattern] },
        ],
      },
    },
  ],
});
