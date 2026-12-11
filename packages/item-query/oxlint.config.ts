import { defineConfig } from "oxlint";

import baseConfig, {
  baseImports,
  jsonWireText,
  itemQuerySchemaPaths,
} from "@zotlit/config/oxlint";
import { restrictImports } from "@zotlit/config/restrict-imports";

const staticVocabulary = {
  group: [
    "./schema",
    "./schema.*",
    "./describe-attachment-query",
    "./describe-attachment-query.*",
    "./describe-annotation-query",
    "./describe-annotation-query.*",
    "./describe-item-query",
    "./describe-item-query.*",
    "#schema*",
    "#describe-*-query*",
  ],
  allowTypeImports: true,
  message: "The static Item Query Schema and vocabulary are build-only.",
};
const errorValueImports = {
  group: ["*"],
  allowTypeImports: true,
  message:
    "src/filter-error.ts holds the Error Value sentences that the value modules and src/diagnose.ts import. Import only types here, so the module stays free of the value modules; write a value that a sentence needs in this file.",
};
const itemQueryImports = restrictImports(baseImports, {
  add: [staticVocabulary],
});
const buildImports = restrictImports(itemQueryImports, {
  allow: [staticVocabulary, ...itemQuerySchemaPaths],
});

export default defineConfig({
  extends: [baseConfig],
  rules: {
    "no-restricted-imports": ["error", itemQueryImports],
  },
  overrides: [
    // diagnostics quote a key or argument as JSON text, and the text sweep keys its cache by a JSON array of strings and numbers
    jsonWireText(["src/request.ts", "src/text-sweep.ts"]),
    {
      // thrown and caught inside this file, never an Effect failure
      files: ["src/filter-plan.ts"],
      rules: { "effecttsgo/extends-native-error": "off" },
    },
    {
      // Static vocabulary generation owns these values.
      files: [
        "src/schema.ts",
        "src/describe-item-query.ts",
        "src/describe-annotation-query.ts",
        "src/describe-attachment-query.ts",
      ],
      rules: {
        "no-restricted-imports": ["error", buildImports],
      },
    },
    {
      // Tests, configs and scripts can import the build-only schema.
      files: [
        "src/**/*.{test,spec}.{ts,tsx,js,jsx}",
        "*.{config,setup}.{ts,js,mjs,cjs}",
        "scripts/**",
      ],
      rules: {
        "no-restricted-imports": ["error", buildImports],
      },
    },
    {
      files: ["src/filter-error.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          restrictImports(itemQueryImports, { add: [errorValueImports] }),
        ],
      },
    },
  ],
});
