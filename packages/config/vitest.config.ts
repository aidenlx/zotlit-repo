import { defineConfig } from "./vitest.base.ts";

export default defineConfig({
  test: {
    include: ["*.test.ts", "src/**/*.test.ts"],
    environment: "node",
  },
});
