import type { Feature, SettingRows } from "#obsidian/feature.ts";
import { Effect } from "effect";
import type { Plugin, SettingDefinitionItem, SettingGroupItem } from "obsidian";
import { PluginSettingTab } from "obsidian";

import { formatErrorMessage } from "@zotlit/obsidian-kit/toast.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  SettingsKey,
  SettingTabContext,
  SettingTabSlots,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";

import { controlValue, writeControlValue } from "./controls.ts";

export interface SettingTabOrder {
  readonly top: readonly string[];
  readonly pages: readonly string[];
}

const PAGES_GROUP = "settings_pages";

export class ShellSettingTab extends PluginSettingTab {
  readonly #ctx: SettingTabContext;
  readonly #features: readonly Feature[];
  readonly #order: SettingTabOrder;
  readonly #shown = new Set<string>();

  constructor(
    plugin: Plugin,
    context: Pick<SettingTabContext, "tab" | "version">,
    {
      features,
      order,
    }: {
      readonly features: readonly Feature[];
      readonly order: SettingTabOrder;
    },
  ) {
    super(plugin.app, plugin);
    this.#features = features;
    this.#order = order;
    this.#ctx = settingTabContext(
      plugin,
      {
        tab: context.tab,
        version: context.version,
        whenShown: (key, effect) => {
          if (this.#shown.has(key)) return;
          this.#shown.add(key);
          void context.tab.run(effect);
        },
      },
      features,
    );
  }

  override hide(): void {
    this.#shown.clear();
    super.hide();
  }

  override getControlValue(key: string): unknown {
    return this.#ctx.tab.sync(controlValue(this.#features, key));
  }

  /**
   * Obsidian awaits the write before it refreshes visibility and enabled state,
   * and it shows no notice for a failed write, so this reports the failure.
   */
  override setControlValue(key: string, value: unknown): Promise<void> {
    return this.#ctx.tab.run(
      writeControlValue(this.#features, key, value),
      m.settings_failed_save(),
    );
  }

  override getSettingDefinitions(): SettingDefinitionItem<SettingsKey>[] {
    return settingDefinitions(this.#ctx, this.#features, this.#order);
  }
}

export function settingTabContext(
  plugin: Pick<Plugin, "app" | "manifest">,
  context: Pick<SettingTabContext, "tab" | "version" | "whenShown">,
  features: readonly Feature[],
): SettingTabContext {
  const ctx: SettingTabContext = {
    ...context,
    app: plugin.app,
    manifest: plugin.manifest,
    slot: (id) => slotRows(features, id, ctx),
  };
  return ctx;
}

export function settingDefinitions(
  ctx: SettingTabContext,
  features: readonly Feature[],
  order: SettingTabOrder,
): SettingDefinitionItem<SettingsKey>[] {
  const entries = new Map<string, SettingRows>();
  for (const feature of features)
    for (const [id, rows] of Object.entries(feature.settingTab.entries ?? {}))
      entries.set(id, rows);
  const rows = (id: string) => {
    const entry = entries.get(id);
    if (!entry)
      throw new Error(`No composed feature gives the setting entry ${id}`);
    return builtRows(ctx, id, entry);
  };
  return [
    ...(order.top.flatMap(rows) as SettingDefinitionItem<SettingsKey>[]),
    {
      type: "group",
      id: PAGES_GROUP,
      items: order.pages.flatMap(rows) as SettingGroupItem<SettingsKey>[],
    },
  ];
}

/** The rows of one owner. An owner that throws loses its own rows only. */
function builtRows(
  ctx: SettingTabContext,
  id: string,
  rows: SettingRows,
): ReturnType<SettingRows> {
  try {
    return rows(ctx);
  } catch (cause) {
    void ctx.tab.run(
      Effect.logError("The rows of a setting entry failed", cause).pipe(
        Effect.annotateLogs({ id }),
        withLogCategory("setting-tab"),
      ),
    );
    return [
      {
        id: `settings_failed:${id}`,
        name: m.settings_rows_failed(),
        desc: formatErrorMessage(cause),
        searchable: false,
      },
    ];
  }
}

function slotRows(
  features: readonly Feature[],
  id: keyof SettingTabSlots,
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsKey>[] {
  return features.flatMap((feature) => {
    const slots: Partial<Record<string, SettingRows>> | undefined =
      feature.settingTab.slots;
    const rows = slots?.[id];
    return (
      rows ? builtRows(ctx, `${id}:${feature.name}`, rows) : []
    ) as SettingDefinitionItem<SettingsKey>[];
  });
}
