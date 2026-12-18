import { defineConfig } from "oxlint";

import baseConfig, {
  jsPlugin,
  nodeAllowed,
  promiseBridge,
} from "@zotlit/config/oxlint";

export default defineConfig({
  jsPlugins: [jsPlugin("oxlint-plugin-item-query.ts")],
  extends: [baseConfig],
  rules: { "zotlit-item-query/no-rendered-cast": "error" },
  overrides: [
    {
      files: ["src/{answer,interface,replica}.ts"],
      rules: { "zotlit-item-query/diagnostic-facts": "error" },
    },
    nodeAllowed(["src/**/*.test.ts", "src/__fixtures__/**", "scripts/**"]),
    promiseBridge(["scripts/**"]),
  ],
});
