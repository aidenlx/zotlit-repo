import { Stream } from "effect";
import type { SettingDefinition } from "obsidian";

import type { RequiredPackName } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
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

const packGateRow = (
  { tab }: SettingTabContext,
  requiredPack: RequiredPackName,
): SettingDefinition<string> => ({
  id: "settings_resource_pack",
  name: PACKS[requiredPack].name,
  render: (setting) => {
    const gate = tab.sync(PackGate);
    const paint = packPromptRow(setting, createFragment());
    return tab.mount(
      paintEach(
        Stream.filter(gate.prompts, (prompt) => prompt !== null),
        ({ text, installLabel }) =>
          paint({
            text,
            button:
              installLabel === null
                ? null
                : {
                    label: installLabel,
                    run: () => void tab.run(gate.install),
                  },
          }),
      ),
    );
  },
});

const packGate = (requiredPack: RequiredPackName) =>
  defineFeature({
    name: "pack gate",
    settingTab: {
      entries: { [PACK_ENTRY]: (ctx) => [packGateRow(ctx, requiredPack)] },
    },
  });

export const gatedHost = (
  host: Pick<
    HostDeclaration<readonly Feature[]>,
    "settings" | "languagePacks" | "requiredPack"
  >,
): HostDeclaration<readonly Feature[]> => ({
  settings: host.settings,
  languagePacks: host.languagePacks,
  requiredPack: host.requiredPack,
  features: [platformBase, packGate(host.requiredPack)],
  settingTab: { top: [PACK_ENTRY], pages: ["advanced"] },
  fileMenu: [],
  folderMenu: [],
});
