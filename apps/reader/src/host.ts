import languagePacks from "virtual:language-packs";

import { defineHost } from "@zotlit/plugin-shell/obsidian/compose.ts";

import type { featuresWith } from "./features.ts";
import { features } from "./features.ts";
import { withHost } from "./services/settings/layer.ts";

export const hostOf = (features: ReturnType<typeof featuresWith>) =>
  defineHost({
    features,
    settings: withHost({}),
    languagePacks,
    requiredPack: "reader",
    settingTab: { top: [], pages: ["reader", "advanced"] },
    fileMenu: [],
    folderMenu: [],
  });

export const host = hostOf(features);
