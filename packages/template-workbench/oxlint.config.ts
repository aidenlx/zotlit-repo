import { defineConfig } from "oxlint";

import baseConfig, {
  filterExpressionEditorPath,
  jsonWireText,
} from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  runtimeImports,
} from "@zotlit/config/oxlint-plugin-code";
import { restrictImports } from "@zotlit/config/restrict-imports";

const SERVICES = ["src/*/cli/**", "src/desktop/view/customize.ts"];

/** The units of src/<layer>/<unit>/, each after the units that it imports, so the units form no cycle. */
const UNITS = [
  "language",
  "data-tree",
  "filter-fields",
  "document",
  "render",
  "lint",
  "workbench-ui",
  "editor",
  "data-explorer",
  "cli",
  "view",
  "profile-settings",
  "protocol",
];

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: [...pluginCodeJsPlugins, "./src/core/lint/oxlint-plugin.ts"],
  rules: {
    ...pluginCodeRules(runtimeImports),
    "zotlit-workbench/no-controller-source-slice": "error",
    "zotlit-workbench/unit-order": [
      "error",
      // A test may also read the Workbench UI's test host.
      { units: UNITS, testUnits: ["workbench-ui"] },
    ],
  },
  overrides: [
    // the checks compare two freshness version maps as JSON text
    jsonWireText([
      "src/desktop/cli/check-plain-document.ts",
      "src/desktop/cli/check-profile-document.ts",
    ]),
    {
      // The expression editor reads the Lezer tree of a Filter Expression (ADR 0062).
      files: ["src/core/language/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(runtimeImports, {
            allow: [filterExpressionEditorPath],
          }),
        ],
      },
    },
    ...pluginCodeOverrides({
      services: SERVICES,
    }),
    {
      // The note preview uses the app's Properties classes, as the editor does.
      files: ["src/desktop/view/preview/markdown.tsx"],
      rules: {
        "zotlit-css/no-obsidian-class": "off",
        "shadcn/no-unknown-classes": "off",
      },
    },
    {
      // The rows and value pills use the app's Properties classes, as the editor does.
      files: [
        "src/obsidian/workbench-ui/match.chips.tsx",
        "src/obsidian/workbench-ui/property-list.tsx",
      ],
      rules: {
        "zotlit-css/no-obsidian-class": "off",
        "shadcn/no-unknown-classes": "off",
      },
    },
    {
      files: ["src/**"],
      excludeFiles: [
        "src/obsidian/workbench-ui/editor-extension.ts",
        // The code pane is no popover: its tooltips go to the body of its window, and the host moves them with the pane.
        "src/obsidian/editor/host.tsx",
      ],
      rules: { "zotlit-workbench/tooltip-owner": "error" },
    },
    {
      files: ["src/core/**"],
      rules: { "zotlit-workbench/no-core-scope": "error" },
    },
    {
      // Tests read their own LF fixtures and set up state that they then check.
      files: ["**/*.test.{ts,tsx}"],
      rules: { "zotlit-workbench/no-controller-source-slice": "off" },
    },
  ],
});
