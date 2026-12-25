import { RELEASE_REPOSITORY } from "@zotlit/config/repositories";
import { catalog } from "@zotlit/plugin-messages/catalog.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import { defineHost } from "@zotlit/plugin-shell/obsidian/compose.ts";

import { mobileFeatures } from "./features.ts";

import { withHost } from "#obsidian/settings/layer.ts";

export const mobileHost = defineHost<typeof mobileFeatures, never>({
  features: mobileFeatures,
  settings: withHost({}),
  languagePack: {
    catalog,
    runtime,
    namespace: "zotlit",
    repository: RELEASE_REPOSITORY,
  },
  settingTab: {
    top: ["account", "literature-notes", "support"],
    pages: ["citations", "zotero", "advanced"],
  },
  fileMenu: [
    "annotation-history",
    "indexed-key",
    "keep-on-device",
    "show-in-library",
    "query-file",
  ],
  folderMenu: ["query-file"],
});
