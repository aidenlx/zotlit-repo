import { fileURLToPath } from "node:url";

import { buildConstants, defineConfig } from "@zotlit/config/vitest";

import { effectEntry } from "./scripts/effect-entry.ts";

export default defineConfig({
  define: buildConstants,
  plugins: [effectEntry("renderer", { vitest: true })],
  test: {
    include: ["src/**/*.test.ts", "scripts/**/*.test.ts"],
    environment: "node",
    clearMocks: true,
    globalSetup: [
      fileURLToPath(
        import.meta.resolve("@zotlit/plugin-messages/vitest-setup"),
      ),
    ],
  },
});
