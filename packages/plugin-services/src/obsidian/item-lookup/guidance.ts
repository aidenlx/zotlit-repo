import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";

import { isIndexBuilding, isIndexIncomplete } from "./search-component.ts";
import type {
  IndexBuilding,
  MissingComponent,
  SearchHit,
  SearchNotice,
} from "./service.ts";

import { packStatusSentence } from "#obsidian/managed-binary/pack-row.ts";

export type SearchRow = SearchHit | SearchNotice;

export function isMissingComponent(row: SearchRow): row is MissingComponent {
  return "status" in row;
}

export function isSearchNotice(row: SearchRow): row is SearchNotice {
  return (
    isMissingComponent(row) || isIndexBuilding(row) || isIndexIncomplete(row)
  );
}

export function indexBuildingSentence({ done, total }: IndexBuilding): string {
  return m.item_search_index_building({ done, total });
}

export function indexIncompleteSentence(): string {
  return m.item_search_index_incomplete_row();
}

export function searchNoticeSentence(notice: SearchNotice): string {
  if (isIndexBuilding(notice)) return indexBuildingSentence(notice);
  if (isIndexIncomplete(notice)) return indexIncompleteSentence();
  return missingComponentSentence(notice.status);
}

export function searchNoticeAction(notice: SearchNotice): (() => void) | null {
  return "open" in notice ? notice.open : null;
}

export function renderSearchNotice(
  el: HTMLElement,
  notice: SearchNotice,
): HTMLButtonElement | null {
  if (isIndexBuilding(notice)) {
    el.setAttribute("data-search-index", "building");
    el.createDiv({ text: indexBuildingSentence(notice) });
    return null;
  }
  if (isIndexIncomplete(notice)) {
    el.setAttribute("data-search-index", "incomplete");
    el.createDiv({ text: indexIncompleteSentence() });
    return el.createEl("button", {
      text: m.item_search_component_open_settings(),
    });
  }
  return renderMissingComponent(el, notice);
}

export function missingComponentSentence(status: PackBinaryStatus): string {
  switch (status.kind) {
    case "pack-outdated":
    case "plugin-outdated":
    case "pack-damaged":
      return packStatusSentence(status);
    case "failed":
      return m.item_search_component_failed();
    default:
      return m.item_search_component_missing();
  }
}

export function missingComponentAction(status: PackBinaryStatus): string {
  return status.kind === "failed"
    ? m.item_search_component_open_settings()
    : m.settings_resource_pack_open();
}

export function renderMissingComponent(
  el: HTMLElement,
  missing: MissingComponent,
): HTMLButtonElement {
  el.setAttribute("data-search-component", missing.status.kind);
  el.createDiv({ text: missingComponentSentence(missing.status) });
  return el.createEl("button", {
    text: missingComponentAction(missing.status),
  });
}
