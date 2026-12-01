import { defineConfig } from "oxlint";

import baseConfig, { promiseBridge } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  overrides: [
    // delay is a Promise API for callers outside Effect; it wraps setTimeout and an AbortSignal.
    promiseBridge(["src/async/delay.ts"]),
    // cannotFail is the one place that turns a failure into a defect.
    {
      files: ["src/cannot-fail.ts"],
      rules: { "zotlit-errors/no-effect-die": "off" },
    },
  ],
});
