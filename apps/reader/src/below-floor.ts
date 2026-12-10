import { belowFloorStart } from "@zotlit/plugin-shell/obsidian/below-floor.ts";

import { obsidian } from "#package-manifest";

export const start = belowFloorStart(obsidian.mobileFloor);
