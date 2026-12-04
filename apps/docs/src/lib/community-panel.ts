export const COMMUNITY_PANEL_CLOSED_KEY = "zotlit:community-panel-closed";

export const WIDE_SCREEN_QUERY = "(min-width: 64rem)";

export interface PanelStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function panelWasClosed(storage?: PanelStorage) {
  try {
    return (
      (storage ?? globalThis.localStorage).getItem(
        COMMUNITY_PANEL_CLOSED_KEY,
      ) === "true"
    );
  } catch {
    return true;
  }
}

export function rememberPanelClosed(storage?: PanelStorage) {
  try {
    (storage ?? globalThis.localStorage).setItem(
      COMMUNITY_PANEL_CLOSED_KEY,
      "true",
    );
  } catch {
    // Storage blocked.
  }
}
