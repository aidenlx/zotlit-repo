import { Stream } from "effect";
import type { SettingDefinition } from "obsidian";

import { PACKS } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { packPromptRow } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { paintEach } from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";

import type { HostDeclaration } from "./compose.ts";
import type { Feature } from "./feature.ts";
import { defineFeature } from "./feature.ts";
import { PackGate } from "./pack-gate.ts";
import { platformBase } from "./platform-base.ts";

const PACK_ENTRY = "resource-pack";

const packGateRow = ({
  tab,
}: SettingTabContext): SettingDefinition<string> => ({
  id: "settings_resource_pack",
  name: PACKS.core.name,
  render: (setting) => {
    const gate = tab.sync(PackGate);
    const paint = packPromptRow(setting, createFragment());
    return tab.mount(
      paintEach(
        Stream.filter(gate.prompts, (prompt) => prompt !== null),
        ({ text, action }) =>
          paint({
            text,
            button: action && {
              label: action.label,
              run: () => void tab.run(gate.act),
            },
          }),
      ),
    );
  },
});

const packGate = defineFeature({
  name: "pack gate",
  settingTab: { entries: { [PACK_ENTRY]: (ctx) => [packGateRow(ctx)] } },
});

/** The plugin behind the closed gate: its settings are loaded and migrated, and none of its features starts. */
export const gatedHost = (
  host: Pick<
    HostDeclaration<readonly Feature[]>,
    "settings" | "languagePacks" | "corePack"
  >,
): HostDeclaration<readonly Feature[]> => ({
  settings: host.settings,
  languagePacks: host.languagePacks,
  corePack: host.corePack,
  features: [platformBase, packGate],
  settingTab: { top: [PACK_ENTRY], pages: ["advanced"] },
  fileMenu: [],
  folderMenu: [],
});
