import type { DummyRuleMap } from "oxlint";
import { defineConfig } from "oxlint";

import baseConfig, { jsonWireText, promiseBridge } from "@zotlit/config/oxlint";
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
    // the worker bootstrap embeds strings as JS literals, and the lookup scope and connection keys are JSON text of plain ids
    jsonWireText([
      "src/client/web-worker.ts",
      "src/worker/citation-lookup.ts",
      "src/worker/connection.ts",
    ]),
    // The Node scripts of this package run outside the Effect programs.
    promiseBridge(["scripts/**"]),
    {
      // thrown inside worker reads and wrapped by toDbUnavailable, never an Effect failure
      files: ["src/contract/snapshot/types.ts"],
      rules: { "effecttsgo/extends-native-error": "off" },
    },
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
      // Test support serves the tests of every layer, over Node SQLite.
      files: ["src/__fixtures__/**"],
      rules: { "no-restricted-imports": ["error", pluginTestImports] },
    },
    ...pluginCodeOverrides({ testImports: pluginTestImports }),
    {
      // These adapters and tests create and stop their Workers themselves.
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
      // A Worker has no Obsidian requestUrl, so the Web API source calls fetch.
      files: ["src/worker/serve-web-api.ts"],
      rules: { "obsidianmd/no-restricted-globals": "off" },
    },
    {
      // The Item Query seed read runs synchronously inside the snapshot answer.
      files: ["src/worker/snapshot/export.ts"],
      rules: { "zotlit-services/no-default-runtime": "off" },
    },
    {
      // @zotlit/db rows carry Temporal.Instant, and this codec codes it for the wire.
      files: ["src/contract/instant-codec.ts"],
      rules: { "zotlit-services/temporal-in-effect": "off" },
    },
  ],
});
