import { fileURLToPath } from "node:url";

import { buildConstants, defineConfig } from "@zotlit/config/vitest";
import { effectEntry } from "@zotlit/plugin-kernel/vite";

export default defineConfig({
  define: buildConstants,
  plugins: [
    effectEntry("renderer", {
      vitest: true,
      scopes: [fileURLToPath(new URL("./src/", import.meta.url))],
    }),
  ],
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    clearMocks: true,
  },
});
