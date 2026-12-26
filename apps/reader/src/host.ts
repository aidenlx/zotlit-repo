import languagePacks from "virtual:language-packs";

import { defineHost } from "@zotlit/plugin-shell/obsidian/compose.ts";

import { features } from "./features.ts";
import { withHost } from "./services/settings/layer.ts";

export const host = defineHost({
  features,
  settings: withHost({}),
  languagePacks,
  requiredPack: "reader",
  settingTab: { top: [], pages: ["reader", "advanced"] },
  fileMenu: [],
  folderMenu: [],
});
