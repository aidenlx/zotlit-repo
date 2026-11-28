import {
  mobileFloorTargets,
  parseMobileFloor,
} from "@zotlit/scripts/obsidian-manifest";

import packageJson from "../package.json" with { type: "json" };

export const MOBILE_FLOOR_TARGETS = mobileFloorTargets(
  parseMobileFloor(packageJson),
);
