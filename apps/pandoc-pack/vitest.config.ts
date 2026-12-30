import { defineConfig } from "@zotlit/config/vitest";

export default defineConfig({
  test: {
    include: ["{scripts,src}/**/*.test.ts"],
    environment: "node",
  },
});
