import { expect, it } from "vitest";

import {
  COMMUNITY_PANEL_CLOSED_KEY,
  panelWasClosed,
  rememberPanelClosed,
} from "./community-panel.ts";

function storage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

const blocked = () => {
  throw new DOMException("Storage blocked", "SecurityError");
};

it("opens on a first visit", () => {
  expect(panelWasClosed(storage())).toBe(false);
});

it("stays closed after the reader closed it", () => {
  const reader = storage();
  rememberPanelClosed(reader);
  expect(reader.items.get(COMMUNITY_PANEL_CLOSED_KEY)).toBe("true");
  expect(panelWasClosed(reader)).toBe(true);
});

it("stays closed when the storage read is blocked", () => {
  expect(panelWasClosed({ ...storage(), getItem: blocked })).toBe(true);
});

it("closes without an error when saving is blocked", () => {
  expect(() =>
    rememberPanelClosed({ ...storage(), setItem: blocked }),
  ).not.toThrow();
});
