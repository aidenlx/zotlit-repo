import { defineConfig } from "@zotlit/config/vitest";

const UI_TESTS = ["src/**/*.test.tsx"];
const DOM_TESTS = ["src/**/*.dom.test.ts"];

export default defineConfig({
  test: {
    environment: "node",
    projects: [
      {
        extends: true,
        test: { name: "react", include: UI_TESTS, environment: "happy-dom" },
      },
      {
        extends: true,
        resolve: {
          alias: {
            react: "preact/compat",
            "react-dom": "preact/compat",
            "@testing-library/react": "@testing-library/preact",
          },
        },
        test: { name: "preact", include: UI_TESTS, environment: "happy-dom" },
      },
      {
        extends: true,
        test: { name: "dom", include: DOM_TESTS, environment: "happy-dom" },
      },
      {
        extends: true,
        test: {
          name: "unit",
          include: ["src/**/*.test.ts", "lint/**/*.test.ts"],
          exclude: DOM_TESTS,
        },
      },
    ],
  },
});
