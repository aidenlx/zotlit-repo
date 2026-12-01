import { defineConfig } from "oxlint";

import baseConfig from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  pluginTestImports,
  runtimeImports,
} from "@zotlit/config/oxlint-plugin-code";

const SERVICES = ["src/*/item-query/**"];

const jobImports = {
  ...runtimeImports,
  paths: runtimeImports.paths.map((path) =>
    path.name === "effect"
      ? {
          ...path,
          importNames: path.importNames?.filter((name) => name !== "Scheduler"),
        }
      : path,
  ),
};

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(runtimeImports),
  overrides: [
    ...pluginCodeOverrides({
      testImports: pluginTestImports,
      services: SERVICES,
    }),
    {
      files: ["src/*/annot-view/*.{ts,tsx}"],
      excludeFiles: ["**/*.test.{ts,tsx}"],
      rules: { "zotlit-design/annotation-view": "error" },
    },
    {
      files: ["src/obsidian/query-view/obsidian-private/**"],
      rules: { "zotlit-private/no-unknown-cast": "error" },
    },
    {
      // A test's fake App stands in for the whole surface.
      files: ["src/obsidian/query-view/obsidian-private/*.test.ts"],
      rules: { "zotlit-private/no-unknown-cast": "off" },
    },
    {
      // The query job installs its own Scheduler.
      files: ["src/worker/item-query/job.ts"],
      rules: { "no-restricted-imports": ["error", jobImports] },
    },
    {
      // Measures main-thread gaps with a real timer on purpose, outside any window.
      files: ["src/desktop/item-query/measure.ts"],
      rules: {
        "zotlit-obsidian/no-global-timer": "off",
        "zotlit-services/timer-in-effect": "off",
      },
    },
  ],
});
