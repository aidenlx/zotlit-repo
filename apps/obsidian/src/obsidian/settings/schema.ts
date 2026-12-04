import { settingsDefinitionOf } from "@zotlit/plugin-shell/obsidian/compose.ts";
import { platform } from "@zotlit/plugin-shell/obsidian/platform.ts";

import { obsidianFeatures } from "#obsidian/features.ts";

export const settingsDefinition = settingsDefinitionOf([
  platform,
  ...obsidianFeatures,
]);

export const { schema } = settingsDefinition;

export const { defaults } = settingsDefinition;
