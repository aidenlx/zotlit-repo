import { defineConfig } from "oxlint";

import baseConfig, {
  jsonWireText,
  jsPlugin,
  scriptImports,
} from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  plugins: ["node"],
  jsPlugins: [jsPlugin("oxlint-plugin-db.ts")],
  rules: { "zotlit-db/inline-prepared": "error" },
  overrides: [
    // per-row Item Query reads pass id lists to SQL as JSON arrays of numbers and strings; a Schema encode per chunk costs about twice as much
    jsonWireText([
      "src/item-query/annotations.ts",
      "src/item-query/attachments.ts",
      "src/item-query/hydrate-chunk.ts",
    ]),
    {
      // plain code throws these; callers wrap each one as the cause of a typed failure
      files: [
        "src/layout/index.ts",
        "src/replica/sync-store.ts",
        "src/template-data/serialize.ts",
      ],
      rules: { "effecttsgo/extends-native-error": "off" },
    },
    {
      // Codegen scripts read src/ by relative path; the @/ alias resolves only for the bundler.
      files: ["scripts/**"],
      rules: {
        "no-restricted-imports": ["error", scriptImports],
      },
    },
  ],
});
