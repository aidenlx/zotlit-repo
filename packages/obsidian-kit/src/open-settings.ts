import { Effect } from "effect";
import type {
  App,
  SettingDefinition,
  SettingDefinitionItem,
  SettingDefinitionPage,
} from "obsidian";

import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";

import { observeResize } from "#observe-resize.ts";

/** Page ids, outermost first, so that a translated or renamed title leaves a link valid. A group adds no segment. */
export type SettingPagePath = readonly SettingDefinitionPage["id"][];

export function openSettingsTab(
  app: App,
  tabId: string,
  pagePath: SettingPagePath = [],
): void {
  app.setting.open();
  const tab = app.setting.openTabById(tabId);
  if (!tab || pagePath.length === 0) return;
  app.setting.navigateToSearchResult({ tab, pagePath: [...pagePath] });
}

export function showsSettingsTab(app: App, tabId: string): boolean {
  return app.setting.isOpen && app.setting.activeTab?.id === tabId;
}

export function revealSetting(
  app: App,
  tabId: string,
  settingId: SettingDefinition["id"],
): void {
  app.setting.open();
  const tab = app.setting.openTabById(tabId);
  const hit = tab && locateSetting(tab.settingItems, settingId);
  if (!tab || !hit) {
    Effect.runSyncWith(logServices)(
      Effect.logDebug("A deep link named no row this tab renders").pipe(
        Effect.annotateLogs({
          tabId,
          settingId,
        }),
        withLogCategory("open-settings"),
      ),
    );
    return;
  }
  // Open the page before the scroll, so that the row is rendered.
  app.setting.navigateToSearchResult({ tab, pagePath: hit.pagePath });
  app.setting.scrollToDefinition(tab, hit.definition);
  const row = tab.getElementForDefinition(hit.definition);
  const page = app.setting.getCurrentPageEl();
  if (row && page) recentreOnResize(page, row);
}

const PERSON_INPUT = ["wheel", "pointerdown", "keydown"] as const;

const notRecentring = (): void => {};
let stopRecentring = notRecentring;

/** Ends the centring of the last revealed row, which listens on the settings window. */
export function releaseRecentring(): void {
  stopRecentring();
}

/**
 * Obsidian slides a settings page in at the size it had when it opened, and opens
 * its own settings window before that window has a size, so the page grows after
 * the scroll that centred the row.
 */
function recentreOnResize(page: HTMLElement, row: HTMLElement): void {
  stopRecentring();
  const { win } = page;
  const resize = observeResize(page, [page], () => {
    if (row.isConnected) row.scrollIntoView({ block: "center" });
    else release();
  });
  function release(): void {
    if (stopRecentring === release) stopRecentring = notRecentring;
    resize[Symbol.dispose]();
    for (const type of PERSON_INPUT)
      win.removeEventListener(type, release, { capture: true });
  }
  for (const type of PERSON_INPUT)
    win.addEventListener(type, release, { capture: true, passive: true });
  stopRecentring = release;
}

/**
 * Obsidian identifies a row by its definition object, and a render replaces those
 * objects, so each call reads the row from the current tab.
 */
function locateSetting(
  items: SettingDefinitionItem[],
  settingId: SettingDefinition["id"],
  pagePath: string[] = [],
): { definition: SettingDefinition; pagePath: string[] } | null {
  for (const item of items) {
    if (!("type" in item)) {
      if (item.id === settingId) return { definition: item, pagePath };
      continue;
    }
    const nested = item.type === "page" ? [...pagePath, item.id] : pagePath;
    const hit = item.items && locateSetting(item.items, settingId, nested);
    if (hit) return hit;
  }
  return null;
}
