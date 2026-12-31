import { layerShareSheet } from "@zotlit/host-files/mobile/share-sheet.ts";
import { shellStart } from "@zotlit/plugin-shell/obsidian/plugin.ts";

import { featuresWith } from "#features.ts";
import { hostOf } from "#host.ts";

export const start = shellStart(hostOf(featuresWith(layerShareSheet)));
