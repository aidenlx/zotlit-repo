import languagePacks from "virtual:language-packs";

import { defineHost } from "@zotlit/plugin-shell/obsidian/compose.ts";

import { mobileFeatures } from "./features.ts";

import { withHost } from "#obsidian/settings/layer.ts";

export const mobileHost = defineHost<typeof mobileFeatures, never>({
  features: mobileFeatures,
  settings: withHost({}),
  languagePacks,
  requiredPack: "core",
  settingTab: {
    top: ["account", "literature-notes", "support"],
    pages: ["citations", "zotero", "advanced"],
  },
  fileMenu: [
    "note-feature",
    "annotation-history",
    "indexed-key",
    "keep-on-device",
    "show-in-library",
    "query-file",
  ],
  folderMenu: ["query-file"],
});
