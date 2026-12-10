import { defineConfig } from "oxlint";

import { nonEffectConfig } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [nonEffectConfig],
  plugins: ["node"],
  overrides: [
    {
      // The bytes of this file are part of the source digest of the Tokenizer Build (scripts/source-digest.ts), so a change to it asks for a new native build.
      files: ["scripts/requirements.ts"],
      rules: {
        "zotlit-regex/arkregex-import": "off",
        "zotlit-regex/capture-group": "off",
      },
    },
  ],
});
