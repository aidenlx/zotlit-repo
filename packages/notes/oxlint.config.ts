import { defineConfig } from "oxlint";

import baseConfig, {
  promiseBridge,
  withoutFileSystemAdapter,
} from "@zotlit/config/oxlint";
import {
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  pluginTestImports,
  runtimeImports,
  withJavaScriptConsent,
  withPatterns,
} from "@zotlit/config/oxlint-plugin-code";

const SERVICES = [
  "src/*/note-feature/**",
  "src/*/note-import/**",
  "src/*/profile/**",
  "src/*/profile-selection/**",
  "src/*/template/**",
  "src/*/batch/*.ts",
];

const NOTE_IDENTITY = "src/core/note-identity.ts";

// A file holds zotero-key or zotero-note-key, never both (ADR 0001).
const noteImports = withPatterns(runtimeImports, [
  {
    group: ["@zotlit/plugin-kernel/constants*"],
    importNames: ["FIELD_ZOTERO_KEY", "FIELD_ZOTERO_NOTE_KEY"],
    message: `Read and write zotero-key and zotero-note-key through ${NOTE_IDENTITY}, so a file keeps one of them.`,
  },
]);

export default defineConfig({
  extends: [baseConfig],
  settings: pluginCodeSettings,
  jsPlugins: pluginCodeJsPlugins,
  rules: pluginCodeRules(noteImports),
  overrides: [
    // A modal dialog hands its answer to a Promise-returning Obsidian callback.
    promiseBridge(["src/desktop/profile/dialogs.ts"]),
    {
      // plain code throws it and Effect code treats it as a defect, never a typed failure
      files: ["src/core/template-preview/restore-template-data.ts"],
      rules: { "effecttsgo/extends-native-error": "off" },
    },
    ...pluginCodeOverrides({
      testImports: pluginTestImports,
      services: SERVICES,
      imports: noteImports,
    }),
    {
      files: [NOTE_IDENTITY],
      rules: { "no-restricted-imports": ["error", runtimeImports] },
    },
    {
      // The JavaScript Templates gate grants the consent that compiles template code.
      files: ["src/obsidian/template/service.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          withJavaScriptConsent(withoutFileSystemAdapter(noteImports)),
        ],
      },
    },
  ],
});
