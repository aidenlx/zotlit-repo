import { defineConfig } from "oxlint";

import baseConfig, { jsonWireText } from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  pluginTestImports,
  runtimeImports,
} from "@zotlit/config/oxlint-plugin-code";
import type { RestrictedImports } from "@zotlit/config/oxlint-plugin-code";

function withoutScanGuard(imports: RestrictedImports): RestrictedImports {
  return {
    ...imports,
    patterns: imports.patterns.filter(
      (pattern) =>
        !(pattern.group ?? []).some((group) =>
          group.endsWith("citation-index/scan.ts"),
        ),
    ),
  };
}

const SERVICES = [
  "src/*/annotation-popover/**",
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
    // the parse answer and the library scopes are plain data, compared or sent as JSON text; the parse runs inside Effect.try
    jsonWireText([
      "src/obsidian/citation-index/lookup-service.ts",
      "src/worker/citation-parse/handlers.ts",
    ]),
    {
      // The editor decoration scans the open document itself, as the parse worker does.
      files: ["src/obsidian/citekey-editor/decorate.ts"],
      rules: {
        "no-restricted-imports": ["error", withoutScanGuard(runtimeImports)],
      },
    },
    ...pluginCodeOverrides({
      testImports: pluginTestImports,
      services: SERVICES,
    }),
    {
      // This adapter owns the effect/rpc Worker creation, shutdown and log transport.
      files: ["src/core/citation-parse/worker-host.ts"],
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
