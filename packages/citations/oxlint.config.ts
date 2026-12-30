import { defineConfig } from "oxlint";

import baseConfig, { jsonWireText } from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  runtimeImports,
  scanPattern,
} from "@zotlit/config/oxlint-plugin-code";
import { restrictImports } from "@zotlit/config/restrict-imports";

const SERVICES = [
  "src/*/annotation-popover/**",
  "src/*/citation-engine/**",
  "src/*/citation-index/**",
  "src/*/citation-parse/**",
  "src/*/citation-popover/**",
  "src/*/citation-text/**",
  "src/*/citekey-editor/**",
  "src/*/citekey-navigation/**",
  "src/*/citekey-reading/**",
  "src/*/graph-citations/**",
  "src/*/pandoc/**",
  "src/*/wikilink-editor/**",
  "src/*/wikilink-reading/**",
];

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(runtimeImports),
  overrides: [
    {
      // The port uses the upstream captures and cannot import the host regex helpers.
      files: ["src/worker/citation-reader/{parser,latex}.ts"],
      rules: {
        "zotlit-regex/capture-group": "off",
        "zotlit-regex/dynamic-pattern": "off",
      },
    },
    // the parse answer and the library scopes are plain data, compared or sent as JSON text; the parse runs inside Effect.try
    // the citation module takes the items and gives its document as JSON text that it makes itself
    jsonWireText([
      "src/obsidian/citation-engine/engine.ts",
      "src/obsidian/citation-index/lookup-service.ts",
      "src/worker/citation-parse/handlers.ts",
    ]),
    {
      // The editor decoration scans the open document itself, as the parse worker does.
      files: ["src/obsidian/citekey-editor/decorate.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(runtimeImports, { allow: [scanPattern] }),
        ],
      },
    },
    ...pluginCodeOverrides({
      services: SERVICES,
    }),
    {
      // Each adapter owns the effect/rpc Worker creation and shutdown.
      files: [
        "src/core/citation-parse/worker-host.ts",
        "src/obsidian/citation-engine/worker-host.ts",
      ],
      rules: { "zotlit-services/worker-rpc": "off" },
    },
    {
      // The worker script is a Pack Entry with a pinned hash, so its protocol is plain messages: with Effect in it, each Effect version would need a new pack.
      files: ["src/core/pandoc/worker-host.ts"],
      rules: { "zotlit-services/worker-rpc": "off" },
    },
    {
      // The test prints where it keeps the fixtures of a failed run.
      files: ["src/core/pandoc/filter/zotlit-cite.pandoc.test.ts"],
      rules: {
        "effecttsgo/global-console": "off",
        "effecttsgo/global-console-in-effect": "off",
      },
    },
    {
      // Clipboard HTML carries no stylesheet, so small caps go inline.
      files: ["src/obsidian/references/copied-bibliography.ts"],
      rules: { "obsidianmd/no-static-styles-assignment": "off" },
    },
  ],
});
