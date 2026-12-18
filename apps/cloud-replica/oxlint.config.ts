import { defineConfig } from "oxlint";

import baseConfig, { nodeAllowed, promiseBridge } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  overrides: [
    nodeAllowed(["src/**/*.test.ts", "src/__fixtures__/**", "scripts/**"]),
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
