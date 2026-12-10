import { defineConfig } from "oxlint";

import baseConfig, { promiseBridge } from "@zotlit/config/oxlint";
import {
  javascriptConsentPath,
  pluginCodeJsPlugins,
  pluginCodeOverrides,
  pluginCodeRules,
  pluginCodeSettings,
  runtimeImports,
} from "@zotlit/config/oxlint-plugin-code";
import { restrictImports } from "@zotlit/config/restrict-imports";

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
const noteIdentityFields = {
  group: ["@zotlit/plugin-kernel/constants*"],
  importNames: ["FIELD_ZOTERO_KEY", "FIELD_ZOTERO_NOTE_KEY"],
  message: `Read and write zotero-key and zotero-note-key through ${NOTE_IDENTITY}, so a file keeps one of them.`,
};
const noteImports = restrictImports(runtimeImports, {
  add: [noteIdentityFields],
});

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
      // Tests build and read the frontmatter that the module writes.
      testAllow: [noteIdentityFields],
      services: SERVICES,
      imports: noteImports,
    }),
    {
      files: [NOTE_IDENTITY],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(noteImports, { allow: [noteIdentityFields] }),
        ],
      },
    },
    {
      // The JavaScript Templates gate grants the consent that compiles template code.
      files: ["src/obsidian/template/service.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(noteImports, { allow: [javascriptConsentPath] }),
        ],
      },
    },
  ],
});
