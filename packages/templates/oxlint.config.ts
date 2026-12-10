import { defineConfig } from "oxlint";

import {
  baseImports,
  nodeGlobals,
  nonEffectConfig,
} from "@zotlit/config/oxlint";
import { etaEnginePaths } from "@zotlit/config/oxlint-plugin-code";
import { restrictImports } from "@zotlit/config/restrict-imports";

export default defineConfig({
  overrides: [
    {
      // Only the engine module constructs Eta, and it takes a JavaScriptConsent.
      files: ["src/**/*.ts"],
      excludeFiles: ["src/index.ts", "src/**/*.test.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(baseImports, { add: etaEnginePaths }),
        ],
      },
    },
    {
      // Date adapters: LiquidJS's `date` filter and template output can hold a Date.
      files: ["src/liquid-date.ts", "src/coerce.ts", "src/coerce.test.ts"],
      rules: {
        "effecttsgo/global-date": "off",
        "no-restricted-globals": ["error", nodeGlobals],
        "typescript/no-restricted-types": "off",
      },
    },
  ],
  extends: [nonEffectConfig],
});
