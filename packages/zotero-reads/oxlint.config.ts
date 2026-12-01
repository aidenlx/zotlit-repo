import type { DummyRuleMap } from "oxlint";
import { defineConfig } from "oxlint";

import baseConfig from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  effectWrapperModules,
  pluginTestImports,
  runtimeImports,
} from "@zotlit/config/oxlint-plugin-code";

const withoutWorkerLayer = (message: string): DummyRuleMap => ({
  "zotlit-imports/no-restricted-module": [
    "error",
    {
      modules: [
        ...effectWrapperModules,
        { files: ["**/packages/zotero-reads/src/worker/**"], message },
      ],
    },
  ],
});

const NOT_TESTS = [
  "src/**/*.test.ts",
  "src/**/__fixtures__/**",
  "src/**/__fixtures__.ts",
];

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(runtimeImports),
  overrides: [
    {
      files: ["src/contract/**"],
      excludeFiles: NOT_TESTS,
      rules: withoutWorkerLayer(
        "The contract is the bottom layer of ZoteroReads; move the shared type here, or take the value as a parameter.",
      ),
    },
    {
      files: ["src/client/**"],
      excludeFiles: NOT_TESTS,
      rules: withoutWorkerLayer(
        "The client imports the contract only; the host passes its capabilities in.",
      ),
    },
    {
      files: ["src/__fixtures__/**"],
      rules: { "no-restricted-imports": ["error", pluginTestImports] },
    },
    ...pluginCodeOverrides({ testImports: pluginTestImports }),
    {
      files: [
        "src/worker/serve.ts",
        "src/worker/worker-launch.ts",
        "src/client/worker-host.ts",
        "src/client/web-worker.ts",
        "src/desktop/replica-driver-node.test.ts",
        "src/worker/replica-rebuild-opfs.browser-test.ts",
        "src/__fixtures__/replica-rebuild-opfs.worker.ts",
      ],
      rules: { "zotlit-services/worker-rpc": "off" },
    },
    {
      files: ["src/worker/serve-web-api.ts"],
      rules: { "obsidianmd/no-restricted-globals": "off" },
    },
    {
      files: ["src/worker/snapshot/export.ts"],
      rules: { "zotlit-services/no-default-runtime": "off" },
    },
    {
      files: ["src/contract/instant-codec.ts"],
      rules: { "zotlit-services/temporal-in-effect": "off" },
    },
  ],
});
