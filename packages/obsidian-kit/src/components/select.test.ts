// @vitest-environment happy-dom
import { render } from "preact";
import { act } from "preact/test-utils";
import { createElement as h } from "react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import type { SelectOption } from "./select.tsx";
import { Select } from "./select.tsx";

import { editorApp } from "#__fixtures__/editor-app.ts";
import { pressTop } from "#__fixtures__/keymap.ts";
import { resetMockPlatform, setMockPlatform } from "#__mocks__/obsidian.ts";
import { AppContext } from "#app-context.ts";

vi.mock("obsidian", async (importOriginal) => ({
  ...(await importOriginal<typeof import("obsidian")>()),
  prepareFuzzySearch: (query: string) => (text: string) =>
    text.includes(query) ? { score: 0, matches: [] } : null,
}));

const OPTIONS: SelectOption[] = [
  { value: "title", label: "title", detail: "title" },
  { value: "dateAdded", label: "Date Added", detail: "dateAdded" },
  { value: "volume", label: "Volume", detail: "volume" },
];

let host: HTMLElement | null = null;
let slot: HTMLElement | null = null;
afterEach(() => {
  if (slot) render(null, slot);
  host?.remove();
  host = null;
  slot = null;
});

function mount(onChange: (next: string) => void = () => {}) {
  host = document.body.appendChild(document.createElement("div"));
  const outside = host.appendChild(document.createElement("button"));
  slot = host.appendChild(document.createElement("div"));
  const app = editorApp();
  render(
    h(AppContext, {
      value: app,
      children: h(Select, {
        "aria-label": "Sort by",
        value: "title",
        onChange,
        options: OPTIONS,
      }),
    }),
    slot,
  );
  const trigger = slot.querySelector<HTMLButtonElement>("button")!;
  const popup = () =>
    document.querySelector<HTMLElement>("[data-select-popup]");
  const key = (init: KeyboardEventInit) =>
    act(() => {
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          ...init,
        }),
      );
    });
  const rows = () =>
    [...popup()!.querySelectorAll<HTMLElement>('[role="option"]')].map(
      (row) => row.textContent,
    );
  return { app, host, trigger, popup, outside, key, rows };
}

it("opens searching for a printable key, on its first match", async () => {
  const { trigger, popup, key, rows } = mount();
  await key({ key: "v" });
  expect(popup()!.querySelector("input")!.value).toBe("v");
  expect(rows()).toEqual(["Volumevolume"]);
  const list = popup()!.querySelector('[role="listbox"]')!;
  expect(list.getAttribute("aria-activedescendant")).toBe(
    popup()!.querySelector('[role="option"]')!.id,
  );
  expect(trigger.getAttribute("aria-controls")).toBe(list.id);
  expect(list.hasAttribute("aria-label")).toBe(false);
});

it("leaves a shortcut and Space to the trigger", async () => {
  const { trigger, popup, key } = mount();
  await key({ key: "v", ctrlKey: true });
  await key({ key: " " });
  expect(popup()).toBeNull();
  expect(trigger.hasAttribute("aria-controls")).toBe(false);
});

it("shuts when focus leaves for its trigger by keyboard, not by a press", async () => {
  const { trigger, popup, key } = mount();
  await key({ key: "ArrowDown" });
  const field = popup()!.querySelector("input")!;
  const leave = (to: Element) =>
    act(() => {
      field.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: to }),
      );
    });
  await act(() => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  await leave(trigger);
  expect(popup()).not.toBeNull();
  document.dispatchEvent(new PointerEvent("pointerup"));
  await leave(trigger);
  expect(popup()).toBeNull();
});

it("shuts when focus leaves for elsewhere", async () => {
  const { popup, outside, key } = mount();
  await key({ key: "ArrowDown" });
  await act(() => {
    popup()!
      .querySelector("input")!
      .dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: outside }),
      );
  });
  expect(popup()).toBeNull();
});

it("keeps undo in its search field, out of a surface around it that steps a history of its own", async () => {
  const { app, host, trigger, popup, key } = mount();
  const surface = vi.fn();
  host.addEventListener("keydown", (event) => {
    if (event.key === "z") surface();
  });
  await key({ key: "ArrowDown" });
  const field = popup()!.querySelector("input")!;

  for (const init of [
    { key: "z", ctrlKey: true },
    { key: "z", ctrlKey: true, shiftKey: true },
    { key: "y", metaKey: true },
  ]) {
    const event = pressTop(app, init, field);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(surface).not.toHaveBeenCalled();

  await act(() => {
    pressTop(app, { key: "z", ctrlKey: true }, trigger);
  });
  expect(surface).toHaveBeenCalledOnce();
});

it("reports a picked row and hands focus back to the trigger", async () => {
  const onChange = vi.fn();
  const { trigger, popup, key } = mount(onChange);
  await key({ key: "ArrowDown" });
  await act(() => {
    popup()!.querySelector<HTMLElement>('[data-value="volume"]')!.click();
  });
  expect(onChange).toHaveBeenCalledWith("volume");
  expect(popup()).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("hands focus back to the trigger when it shuts from its search field", async () => {
  const { trigger, popup, key } = mount();
  await key({ key: "ArrowDown" });
  expect(document.activeElement).toBe(popup()!.querySelector("input"));
  await act(() => {
    document.body.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
  });
  expect(document.activeElement).toBe(trigger);
});

it("on a phone, keeps its sheet open as focus moves there from the trigger, and reports a picked row", async () => {
  setMockPlatform({ isMobile: true, isPhone: true });
  onTestFinished(resetMockPlatform);
  const onChange = vi.fn();
  const { trigger, popup } = mount(onChange);
  trigger.focus();
  await act(() => trigger.click());
  expect(popup()!.contains(document.activeElement)).toBe(true);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  await act(() =>
    popup()!.querySelector<HTMLElement>('[data-value="volume"]')!.click(),
  );
  expect(onChange).toHaveBeenCalledExactlyOnceWith("volume");
});
