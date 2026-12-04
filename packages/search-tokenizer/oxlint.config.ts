import { defineConfig } from "oxlint";

import { nonEffectConfig } from "@zotlit/config/oxlint";

export default defineConfig({
  extends: [nonEffectConfig],
  plugins: ["node"],
});
