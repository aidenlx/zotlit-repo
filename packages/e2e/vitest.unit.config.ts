import { defineConfig } from "@zotlit/config/vitest";

import { pageTransform } from "./page-transform.ts";

export default defineConfig({
  oxc: pageTransform,
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
