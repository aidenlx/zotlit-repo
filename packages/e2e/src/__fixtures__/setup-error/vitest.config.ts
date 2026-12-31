import { join, resolve } from "node:path";
import { defineConfig } from "vitest/config";

const neverReachedTest = "ob-run.test.ts";

export default defineConfig({
  test: {
    root: resolve(import.meta.dirname, "../.."),
    include: [neverReachedTest],
    globalSetup: [join(import.meta.dirname, "setup.ts")],
    environment: "node",
  },
});
