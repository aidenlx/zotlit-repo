import { defineConfig } from "oxlint";

import baseConfig, {
  jsPlugin,
  nodeAllowed,
  promiseBridge,
} from "@zotlit/config/oxlint";

export default defineConfig({
  jsPlugins: [jsPlugin("oxlint-plugin-item-query.ts")],
  extends: [baseConfig],
  rules: { "zotlit-item-query/no-reply-cast": "error" },
  overrides: [
    {
      files: ["src/answer.ts"],
      rules: {
        "no-restricted-properties": [
          "error",
          {
            object: "JSON",
            property: "stringify",
            message: "Use the query envelope serializer for replica replies.",
          },
        ],
      },
    },
    {
      files: ["src/{answer,interface,replica}.ts"],
      rules: { "zotlit-item-query/diagnostic-facts": "error" },
    },
    nodeAllowed(["src/**/*.test.ts", "src/__fixtures__/**", "scripts/**"]),
    // The compatibility flag `nodejs_compat` of the script gives node:zlib.
    nodeAllowed(["src/pdf-text-reads.ts"]),
    promiseBridge(["scripts/**"]),
    {
      // On Cloudflare a call to the object gets in at a real timer of 0 ms; Effect.sleep(0) is the yield of Effect, not a timer.
      files: ["src/query-stop.ts"],
      rules: {
        "zotlit-services/timer-in-effect": "off",
        "effecttsgo/global-timers-in-effect": "off",
      },
    },
  ],
});
