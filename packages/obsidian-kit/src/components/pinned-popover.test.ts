// @vitest-environment happy-dom
import { render } from "preact";
import { act } from "preact/test-utils";
import { createElement as h, createRef } from "react";
import { afterEach, expect, it, vi } from "vitest";

import type { PageKey, PinnedPopoverHandle } from "./pinned-popover.tsx";
import { besidePlace, PinnedPopover } from "./pinned-popover.tsx";

import { editorApp } from "#__fixtures__/editor-app.ts";
import { pressTop } from "#__fixtures__/keymap.ts";
import { AppContext } from "#app-context.ts";

let host: HTMLElement | null = null;
afterEach(() => {
  const mounted = host;
  if (mounted) void act(() => render(null, mounted));
  host?.remove();
  host = null;
  vi.restoreAllMocks();
});

function mount(
  options: {
    onEscape?: () => boolean;
    initialFocus?: boolean;
    pageKeys?: PageKey[];
  } = {},
) {
  host = document.body.appendChild(document.createElement("div"));
  const anchor = createRef<HTMLButtonElement>();
  const handle = createRef<PinnedPopoverHandle>();
  const app = editorApp();
  render(
    h(AppContext, {
      value: app,
      children: [
        h("button", { key: "anchor", ref: anchor, type: "button" }, "Fields"),
        h(PinnedPopover, {
          key: "popover",
          anchor,
          handle,
          onEscape: options.onEscape,
          initialFocus: options.initialFocus,
          pageKeys: options.pageKeys,
          className: "surface",
          children: h("input", { "aria-label": "Search" }),
        }),
      ],
    }),
    host,
  );
  const shell = () => document.querySelector<HTMLElement>(".zt-pinned-popover");
  return { app, anchor, handle, shell };
}

it("stands beside a box, level with its anchor, on the side with more room", () => {
  expect(
    besidePlace({
      box: new DOMRect(672, 50, 320, 400),
      rowTop: 120,
      bounds: { left: 0, right: 1000 },
      gap: 8,
      width: 288,
      height: 200,
    }),
  ).toEqual({ left: 376, top: 120 });
});

it("stays inside the box's height, and stands right of a box at the left edge", () => {
  expect(
    besidePlace({
      box: new DOMRect(0, 50, 320, 400),
      rowTop: 420,
      bounds: { left: 0, right: 1000 },
      gap: 8,
      width: 288,
      height: 200,
    }),
  ).toEqual({ left: 328, top: 250 });
});

it("asks onEscape first, and closes on an Escape it leaves", async () => {
  let take = true;
  const { app, handle, shell } = mount({ onEscape: () => take });
  await act(() => handle.current!.show());
  const pressed = pressTop(app, { key: "Escape" }, shell()!);
  expect(pressed.defaultPrevented).toBe(true);
  expect(shell()!.isConnected).toBe(true);
  take = false;
  await act(() => {
    pressTop(app, { key: "Escape" }, shell()!);
  });
  expect(shell()).toBeNull();
});

it("leaves Escape to an input method composing", async () => {
  const { app, handle, shell } = mount();
  await act(() => handle.current!.show());
  const pressed = pressTop(app, { key: "Escape", isComposing: true }, shell()!);
  expect(pressed.defaultPrevented).toBe(false);
  expect(shell()).not.toBeNull();
});

it("leaves focus where it is as it opens, with initialFocus off", async () => {
  const { anchor, handle } = mount({ initialFocus: false });
  anchor.current!.focus();
  await act(() => handle.current!.show());
  expect(document.activeElement).toBe(anchor.current);
});

it("lets the page hear its page keys, which no hotkey behind it takes", async () => {
  const hotkey = vi.fn(() => false);
  const { app, handle, shell } = mount({
    pageKeys: [{ modifiers: ["Ctrl"], key: "Enter" }],
  });
  app.scope.register(["Ctrl"], "Enter", hotkey);
  await act(() => handle.current!.show());
  const heard = vi.fn();
  shell()!.addEventListener("keydown", heard);
  const pressed = pressTop(app, { key: "Enter", ctrlKey: true }, shell()!);
  expect(hotkey).not.toHaveBeenCalled();
  expect(pressed.defaultPrevented).toBe(false);
  expect(heard).toHaveBeenCalledTimes(1);
});

async function pressOutside(target: HTMLElement) {
  vi.useFakeTimers();
  try {
    await act(() => {
      target.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0 }),
      );
      if (target.tabIndex >= 0) target.focus();
      else (document.activeElement as HTMLElement | null)?.blur();
    });
    await act(() => {
      vi.runOnlyPendingTimers();
    });
  } finally {
    vi.useRealTimers();
  }
}

it("closes on a press outside, and hands focus to its anchor when the press focused nothing", async () => {
  const { anchor, handle, shell } = mount();
  await act(() => handle.current!.show());
  shell()!.querySelector("input")!.focus();
  const heading = document.body.appendChild(document.createElement("h2"));
  await pressOutside(heading);
  expect(shell()).toBeNull();
  expect(document.activeElement).toBe(anchor.current);
  heading.remove();
});

it("closes on a press outside, and leaves focus on the focusable place pressed", async () => {
  const { handle, shell } = mount();
  await act(() => handle.current!.show());
  shell()!.querySelector("input")!.focus();
  const other = document.body.appendChild(document.createElement("button"));
  await pressOutside(other);
  expect(shell()).toBeNull();
  expect(document.activeElement).toBe(other);
  other.remove();
});

it("hides as it unmounts in the frame it opened in", () => {
  const { handle, shell } = mount();
  handle.current!.show();
  expect(shell()).not.toBeNull();
  render(null, host!);
  expect(shell()).toBeNull();
});
