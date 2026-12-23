import type { OnlineLibraryStatus } from "#obsidian/library-source/status.ts";

import { revealSetting } from "@zotlit/obsidian-kit/open-settings.ts";
import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { showPluginPage } from "@zotlit/obsidian-kit/plugin-page.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import {
  ONLINE_STATUS_ROW,
  SEARCH_COMPONENT_ROW,
  SEARCH_INDEX_ROW,
} from "./search-component.ts";
import type {
  AwaitingCopy,
  SearchComponentCause,
  SearchState,
} from "./search-state.ts";
import type { SearchHit } from "./service.ts";

import {
  formatSyncTime,
  lastSyncOf,
  statusText,
  syncPhaseOf,
} from "#obsidian/library-source/status.ts";
import { openResourcePackPage } from "#obsidian/managed-binary/pack-platform.ts";
import { packStatusSentence } from "#obsidian/managed-binary/pack-row.ts";

export type SearchTarget =
  | { readonly kind: "setting"; readonly row: string }
  | { readonly kind: "pack-page" }
  | { readonly kind: "plugin-page" };

export interface SearchAction {
  readonly label: string;
  readonly target: SearchTarget;
}

export interface SearchGuidance {
  readonly text: string;
  readonly action: SearchAction | null;
  readonly marker: readonly [attribute: string, value: string];
}

const openSettings = (row: string): SearchAction => ({
  label: m.item_search_component_open_settings(),
  target: { kind: "setting", row },
});

const openAccountPage = (kind: "pack-page" | "plugin-page"): SearchAction => ({
  label: m.settings_resource_pack_open(),
  target: { kind },
});

export function awaitingCopyOf(
  status: OnlineLibraryStatus,
): AwaitingCopy | null {
  if (status.kind !== "running" || lastSyncOf(status.sync) !== null)
    return null;
  const phase = syncPhaseOf(status.sync);
  return {
    _tag: "AwaitingCopy",
    text:
      phase?.kind === "download" && phase.total !== null
        ? m.item_search_library_downloading({
            done: String(phase.done),
            total: String(phase.total),
          })
        : statusText(status, formatSyncTime),
    syncing: phase !== null,
  };
}

export function searchGuidance(state: SearchState): SearchGuidance | null {
  switch (state._tag) {
    case "Idle":
    case "Ready":
      return null;
    case "Building":
      return {
        text: m.item_search_index_building({
          done: state.done,
          total: state.total,
        }),
        action: null,
        marker: ["data-search-index", "building"],
      };
    case "Incomplete":
      return {
        text: m.item_search_index_incomplete_row(),
        action: openSettings(SEARCH_INDEX_ROW),
        marker: ["data-search-index", "incomplete"],
      };
    case "Unavailable":
      return {
        text: m.item_search_unavailable(),
        action: openSettings(ONLINE_STATUS_ROW),
        marker: ["data-search-index", "unavailable"],
      };
    case "AwaitingCopy":
      return {
        text: state.text,
        action: state.syncing ? null : openSettings(ONLINE_STATUS_ROW),
        marker: ["data-search-index", "awaiting-copy"],
      };
    case "ComponentMissing":
      return {
        ...componentGuidance(state.cause, state.component),
        marker: ["data-search-component", state.cause.kind],
      };
  }
}

function componentGuidance(
  cause: SearchComponentCause,
  component: Extract<SearchState, { _tag: "ComponentMissing" }>["component"],
): Omit<SearchGuidance, "marker"> {
  switch (cause.kind) {
    case "pack-absent":
      return {
        text: m.item_search_component_missing(),
        action: openAccountPage("pack-page"),
      };
    case "pack-outdated":
    case "pack-damaged":
      return {
        text: packStatusSentence(cause),
        action: openAccountPage("pack-page"),
      };
    case "plugin-outdated":
      return {
        text: packStatusSentence(cause),
        action: openAccountPage("plugin-page"),
      };
    case "unsupported-platform":
      return {
        text: m.settings_search_tokenizer_unsupported({
          platform: cause.platform,
        }),
        action: openAccountPage("plugin-page"),
      };
    case "failed":
      return component === "search-tokenizer"
        ? {
            text: m.item_search_component_failed(),
            action: openSettings(SEARCH_COMPONENT_ROW),
          }
        : {
            text: m.item_search_engine_failed(),
            action: openSettings(ONLINE_STATUS_ROW),
          };
  }
}

export function openSearchTarget(
  target: SearchTarget,
  host: Pick<PluginHost["Service"], "app" | "manifest">,
): void {
  switch (target.kind) {
    case "setting":
      revealSetting(host.app, host.manifest.id, target.row);
      return;
    case "pack-page":
      openResourcePackPage();
      return;
    case "plugin-page":
      window.open(showPluginPage(host.manifest.id));
  }
}

export function renderSearchGuidance(
  el: HTMLElement,
  guidance: SearchGuidance,
): HTMLButtonElement | null {
  el.setAttribute(...guidance.marker);
  el.createDiv({ text: guidance.text, attr: { role: "status" } });
  return guidance.action === null
    ? null
    : el.createEl("button", { text: guidance.action.label });
}

export type SearchRow = SearchHit | SearchGuidance;

export function isSearchGuidance(row: SearchRow): row is SearchGuidance {
  return !("item" in row);
}
