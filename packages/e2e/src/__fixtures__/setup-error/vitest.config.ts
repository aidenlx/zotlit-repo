import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: ["case.probe.ts"],
    globalSetup: ["./setup.ts"],
    environment: "node",
  },
});
