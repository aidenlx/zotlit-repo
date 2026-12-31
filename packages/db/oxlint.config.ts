import { defineConfig } from "oxlint";

import baseConfig, {
  integerDomainTypes,
  jsonWireText,
  scriptImports,
} from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [baseConfig],
  plugins: ["node"],
  rules: {
    "zotlit-db/private-domain-map": "error",
    "zotlit-db/match-row-id": "error",
    "zotlit-db/no-domain-cast": ["error", { types: integerDomainTypes() }],
  },
  overrides: [
    {
      files: ["src/item-query/**"],
      rules: {
        "zotlit-db/item-query-statement": "error",
        "zotlit-db/keyed-reads": "error",
      },
    },
    {
      files: ["src/queries/**"],
      rules: { "zotlit-db/keyed-reads": "error" },
    },
    {
      // readRows is the code that this rule sends each read to; the sort spill reads and writes only its own temp tables
      files: ["src/item-query/database.ts", "src/item-query/sorted-pages.ts"],
      rules: {
        "zotlit-db/item-query-statement": "off",
        "zotlit-db/keyed-reads": "off",
      },
    },
    {
      // tests and fixtures build rows and maps of raw Zotero values, and check the identity that getZoteroIdentity reads
      files: ["**/*.test.ts", "**/__fixtures__/**"],
      rules: {
        "zotlit-db/account-user-id": "off",
        "zotlit-db/private-domain-map": "off",
        "zotlit-db/no-domain-cast": "off",
        "zotlit-db/item-query-statement": "off",
        "zotlit-db/keyed-reads": "off",
      },
    },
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
        "src/template-data/removed-fields.ts",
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
