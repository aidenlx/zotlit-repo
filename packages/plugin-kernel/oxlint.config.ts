import { defineConfig } from "oxlint";

import baseConfig, { promiseBridge } from "@zotlit/config/oxlint";
import {
  effectRuntimePaths,
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  runtimeImports,
} from "@zotlit/config/oxlint-plugin-code";
import { restrictImports } from "@zotlit/config/restrict-imports";

const wrapperModules = {
  group: [
    "./effect.ts",
    "./effect-runtime.ts",
    "./effect-worker.ts",
    "./effect-worker-runtime.ts",
    "./effect-vitest.ts",
  ],
  message:
    'Import from "effect" or "@effect/vitest": the effectEntry Vite plugin (scripts/effect-entry.ts) resolves them to these wrappers.',
};
const kernelImports = restrictImports(runtimeImports, {
  add: [
    wrapperModules,
    {
      group: ["@zotlit/db/client/node"],
      message:
        "The kernel is host-free, and its tests hold it to that; take the database client as a value.",
    },
  ],
});

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(kernelImports),
  overrides: [
    // A MessageChannel message resolves the macrotask yield that non-Effect callers await.
    promiseBridge(["src/yield-to-main.ts"]),
    ...pluginCodeOverrides({
      testAllow: [wrapperModules],
      imports: kernelImports,
    }),
    {
      files: ["src/effect-stream.ts"],
      rules: { "zotlit-services/no-hand-subscribe": "off" },
    },
    {
      // The function that the rule points to.
      files: ["src/atom-registry.ts"],
      rules: { "zotlit-services/atom-registry-make": "off" },
    },
    {
      // The helper that the rule points to.
      files: ["src/effect-scope.ts"],
      rules: { "zotlit-services/scope-closed": "off" },
    },
    {
      // The bridge and the test entry point build the runners that the rule points to.
      files: ["src/effect-bridge.ts", "src/effect-vitest.ts"],
      rules: { "zotlit-services/no-default-runtime": "off" },
    },
    {
      // Backlog: run the Effect through the bridge or a runtime, then remove the file.
      files: ["src/effect-scope.ts"],
      rules: { "zotlit-services/no-default-runtime": "off" },
    },
    {
      // The log port reports its own failure on the console.
      files: ["src/worker/effect-log-port.ts"],
      rules: { "effecttsgo/global-console": "off" },
    },
    {
      // Converts the Effect Clock into a Temporal function for a non-Effect core.
      files: ["src/worker/effect-clock.ts"],
      rules: { "zotlit-services/clock-time": "off" },
    },
    {
      // Converts between Effect's DateTime and Clock and the Temporal of plain code.
      files: ["src/worker/effect-clock.ts", "src/worker/effect-clock.test.ts"],
      rules: { "zotlit-services/temporal-in-effect": "off" },
    },
    {
      // The wrappers reach the real package (NATIVE in scripts/effect-entry.ts).
      files: [
        "src/browser-scheduler.ts",
        "src/worker/scheduling.ts",
        "src/effect.ts",
        "src/effect-layer.ts",
        "src/effect-log.ts",
        "src/effect-runtime.ts",
        "src/effect-runtime-factory.ts",
        "src/effect-services.ts",
        "src/effect-vitest.ts",
        "src/effect-worker.ts",
        "src/effect-worker-runtime.ts",
      ],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(kernelImports, {
            allow: [wrapperModules, ...effectRuntimePaths],
          }),
        ],
      },
    },
    {
      // ZotLit Cloud keeps a copy of the machine module.
      files: ["src/worker/machine/**"],
      excludeFiles: ["**/*.test.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(kernelImports, {
            add: [
              {
                group: ["*", "!effect", "!effect/**", "!./*.ts"],
                message:
                  "The machine module imports only effect and its own files: ZotLit Cloud keeps a copy of them, so a change here goes to both repositories.",
              },
            ],
          }),
        ],
        // An import() type reaches a file that no import declaration names.
        "typescript/consistent-type-imports": [
          "error",
          {
            fixStyle: "separate-type-imports",
            disallowTypeAnnotations: true,
          },
        ],
      },
    },
  ],
});
