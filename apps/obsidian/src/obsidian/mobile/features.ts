import { platform } from "@zotlit/plugin-shell/obsidian/platform.ts";

import { mobileCapabilities } from "./capabilities.ts";

import { obsidianFeatures } from "#obsidian/features.ts";

export const mobileFeatures = [
  platform,
  mobileCapabilities,
  ...obsidianFeatures,
] as const;
