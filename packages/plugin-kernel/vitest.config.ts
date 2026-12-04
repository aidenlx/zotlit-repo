import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

import { buildConstants, testDefaults } from "@zotlit/config/vitest";

import { effectEntry } from "./scripts/effect-entry.ts";

export default defineConfig({
  define: buildConstants,
  plugins: [effectEntry("renderer", { vitest: true })],
  test: {
    ...testDefaults,
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    environment: "node",
    clearMocks: true,
    globalSetup: [
      ...testDefaults.globalSetup,
      fileURLToPath(
        import.meta.resolve("@zotlit/plugin-messages/vitest-setup"),
      ),
    ],
  },
});
