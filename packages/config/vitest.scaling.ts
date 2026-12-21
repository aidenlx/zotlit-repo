import { testDefaults } from "./vitest.base.ts";

export default {
  test: {
    ...testDefaults,
    include: ["src/**/*-scaling.bench.ts"],
    environment: "node",
    fileParallelism: false,
  },
};
