import type { HoverAction } from "#core/citation-index/settings.ts";
import { Option } from "effect";
import type {
  SettingDefinitionGroup,
  SettingDefinitionItem,
  SettingDefinitionPage,
  SettingGroupItem,
} from "obsidian";

import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {} from "@zotlit/plugin-services/core/item-lookup/settings.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { citationLocaleError } from "#core/citation-index/settings.ts";
import { CitationPopover } from "#obsidian/citation-popover/service.ts";
import { GRAPH_CORE_PLUGIN_ID } from "#obsidian/graph-citations/install.ts";

declare module "@zotlit/plugin-services/obsidian/setting-tab/context.ts" {
  interface SettingTabSlots {
    "citations.suggestions": unknown;
    "citations.citation-text": unknown;
    "citations.export": unknown;
    "citations.native-pandoc": unknown;
  }
}

export const citationsPageSlots = {
  suggestions: "citations.suggestions",
  citationText: "citations.citation-text",
  export: "citations.export",
  nativePandoc: "citations.native-pandoc",
} as const;

const currentSettings = PluginSettings.use((settings) => settings.current);

export function citationsPage(
  ctx: SettingTabContext,
): SettingDefinitionPage<SettingsKey> {
  return {
    type: "page",
    id: "settings_page_citations",
    name: m.settings_page_citations(),
    desc: m.settings_page_citations_desc(),
    items: citationsPageItems(ctx),
  };
}

export function citationsPageItems(
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsKey>[] {
  return [
    {
      type: "group",
      id: "settings_citation_suggestions",
      heading: m.settings_citation_suggestions_heading(),
      items: [
        {
          id: "settings_citation_suggester",
          name: m.settings_citation_suggester_name(),
          desc: m.settings_citation_suggester_desc(),
          control: { type: "toggle", key: "citation.editor-suggester" },
        },
        {
          id: "settings_citation_at_trigger",
          name: m.settings_citation_at_trigger_name(),
          desc: m.settings_citation_at_trigger_desc(),
          visible: () =>
            ctx.tab.sync(currentSettings)["citation.editor-suggester"],
          control: { type: "toggle", key: "citation.at-trigger" },
        },
        {
          id: "settings_citation_show_citekey",
          name: m.settings_citation_show_citekey_name(),
          desc: m.settings_citation_show_citekey_desc(),
          control: {
            type: "toggle",
            key: "citation.show-citekey-in-suggester",
          },
        },
        ...(ctx.slot(
          citationsPageSlots.suggestions,
        ) as SettingGroupItem<SettingsKey>[]),
      ],
    },
    {
      type: "group",
      id: "settings_citation_sources",
      heading: m.settings_citation_sources_heading(),
      items: [
        {
          id: "settings_citation_pandoc_citations",
          name: m.settings_citation_pandoc_citations_name(),
          desc: m.settings_citation_pandoc_citations_desc(),
          control: { type: "toggle", key: "citation.pandoc-citations" },
        },
        {
          id: "settings_citation_wikilink_citations",
          name: m.settings_citation_wikilink_citations_name(),
          desc: m.settings_citation_wikilink_citations_desc(),
          control: { type: "toggle", key: "citation.wikilink-citations" },
        },
        {
          id: "settings_citation_annotation_citations",
          name: m.settings_citation_annotation_citations_name(),
          desc: m.settings_citation_annotation_citations_desc(),
          control: { type: "toggle", key: "citation.annotation-citations" },
        },
      ],
    },
    {
      type: "group",
      id: "settings_citation_graph_heading",
      heading: m.settings_citation_graph_heading(),
      items: [
        {
          id: "settings_citation_graph",
          name: m.settings_citation_graph_name(),
          desc: graphCitationsDescription(ctx),
          control: { type: "toggle", key: "citation.graph-citations" },
        },
      ],
    },
    {
      type: "group",
      id: "settings_citation_editor",
      heading: m.settings_citation_editor_heading(),
      items: [
        {
          id: "settings_citation_show_formatted",
          name: m.settings_citation_show_formatted_name(),
          desc: m.settings_citation_show_formatted_desc(),
          control: { type: "toggle", key: "citation.show-formatted" },
        },
        {
          id: "settings_citation_render_annotation_citations",
          name: m.settings_citation_render_annotation_citations_name(),
          desc: m.settings_citation_render_annotation_citations_desc(),
          control: {
            type: "toggle",
            key: "citation.render-annotation-citations",
          },
        },
        {
          id: "settings_citation_open_as_links",
          name: m.settings_citation_open_as_links_name(),
          desc: m.settings_citation_open_as_links_desc(),
          control: { type: "toggle", key: "citation.open-as-links" },
        },
      ],
    },
    ...(Platform.isPhone ? [] : [hoverGroup(ctx)]),
    {
      type: "group",
      id: "settings_citation_references",
      heading: m.settings_citation_references_heading(),
      items: [
        {
          id: "settings_citation_locale",
          name: m.settings_citation_locale_name(),
          desc: m.settings_citation_locale_desc(),
          control: {
            type: "text",
            key: "citation.locale",
            defaultValue: "",
            placeholder: m.settings_citation_locale_default(),
            validate: citationLocaleError,
          },
        },
      ],
    },
    ...ctx.slot(citationsPageSlots.citationText),
    ...ctx.slot(citationsPageSlots.export),
    ...ctx.slot(citationsPageSlots.nativePandoc),
  ];
}

function hoverGroup(
  ctx: SettingTabContext,
): SettingDefinitionGroup<SettingsKey> {
  return {
    type: "group",
    id: "settings_citation_hover",
    heading: m.settings_citation_hover_heading(),
    items: [
      {
        id: "settings_citation_hover_action",
        name: m.settings_citation_hover_action_name(),
        desc: m.settings_citation_hover_action_desc(),
        control: {
          type: "dropdown",
          key: "citation.hover-action",
          options: hoverActionOptions(ctx),
        },
      },
      requireModPage(ctx),
    ],
  };
}

function graphCitationsDescription(ctx: SettingTabContext): string {
  return ctx.app.internalPlugins.getEnabledPluginById(GRAPH_CORE_PLUGIN_ID)
    ? m.settings_citation_graph_desc()
    : m.settings_citation_graph_desc_disabled();
}

function hasCitationPopover(ctx: SettingTabContext): boolean {
  return Option.isSome(ctx.tab.sync(CitationPopover));
}

function hoverAction(ctx: SettingTabContext): HoverAction {
  return ctx.tab.sync(currentSettings)["citation.hover-action"];
}

function hoverActionOptions(
  ctx: SettingTabContext,
): Partial<Record<HoverAction, string>> {
  return {
    off: m.settings_citation_hover_action_off(),
    ...popoverOption(ctx),
    "page-preview": m.settings_citation_hover_action_page_preview(),
  };
}

function popoverOption(
  ctx: SettingTabContext,
): Partial<Record<HoverAction, string>> {
  if (hasCitationPopover(ctx))
    return { popover: m.settings_citation_hover_action_popover() };
  return hoverAction(ctx) === "popover"
    ? { popover: m.settings_citation_hover_action_popover_on_computer() }
    : {};
}

const REQUIRE_MOD_KEYS = [
  [
    "citation.hover-require-mod-source",
    "settings_citation_hover_mod_source",
    m.settings_citation_hover_mod_source_name,
  ],
  [
    "citation.hover-require-mod-live-preview",
    "settings_citation_hover_mod_live_preview",
    m.settings_citation_hover_mod_live_preview_name,
  ],
  [
    "citation.hover-require-mod-reading",
    "settings_citation_hover_mod_reading",
    m.settings_citation_hover_mod_reading_name,
  ],
  [
    "citation.hover-require-mod-graph",
    "settings_citation_hover_mod_graph",
    m.settings_citation_hover_mod_graph_name,
  ],
] as const satisfies readonly (readonly [SettingsKey, string, () => string])[];

function requireModPage(
  ctx: SettingTabContext,
): SettingDefinitionPage<SettingsKey> {
  return {
    type: "page",
    id: "settings_citation_hover_mod_page",
    name: m.settings_citation_hover_mod_page_name(),
    desc: m.settings_citation_hover_mod_desc(),
    visible: () => hasCitationPopover(ctx) && hoverAction(ctx) === "popover",
    items: REQUIRE_MOD_KEYS.map(([key, id, name]) => ({
      id,
      name: name(),
      control: { type: "toggle", key },
    })),
  };
}

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    CitationPopover: CitationPopover;
  }
}
