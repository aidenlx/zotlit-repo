import { act } from "preact/test-utils";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { Disclosure } from "./disclosure.tsx";

function mount() {
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (props: Parameters<typeof Disclosure>[0]) =>
    act(async () => {
      root.render(createElement(Disclosure, props));
    });
  const button = () => container.querySelector("button")!;
  return { root, render, button };
}

it("reports the next state and mirrors the open state in aria-expanded", async () => {
  const { root, render, button } = mount();
  const change = vi.fn();
  await render({
    open: false,
    onOpenChange: change,
    variant: "link",
    children: "Fields",
  });
  expect(button().getAttribute("aria-expanded")).toBe("false");
  expect(button().getAttribute("type")).toBe("button");
  await act(async () => button().click());
  expect(change).toHaveBeenCalledWith(true);
  await render({
    open: true,
    onOpenChange: change,
    variant: "link",
    children: "Fields",
  });
  expect(button().getAttribute("aria-expanded")).toBe("true");
  await act(async () => button().click());
  expect(change).toHaveBeenLastCalledWith(false);
  root.unmount();
});

it("leaves the state alone when the click handler prevents the default", async () => {
  const { root, render, button } = mount();
  const change = vi.fn();
  await render({
    open: false,
    onOpenChange: change,
    onClick: (event) => event.preventDefault(),
  });
  await act(async () => button().click());
  expect(change).not.toHaveBeenCalled();
  root.unmount();
});

it("puts the chevron before the label of an icon or heading and after a link", async () => {
  const { root, render, button } = mount();
  await render({ open: false, variant: "icon" });
  expect(button().firstElementChild?.tagName.toLowerCase()).toBe("svg");
  await render({ open: false, variant: "heading", children: "Group" });
  expect(button().firstElementChild?.tagName.toLowerCase()).toBe("svg");
  await render({ open: false, variant: "link", children: "Fields" });
  expect(button().lastElementChild?.tagName.toLowerCase()).toBe("svg");
  root.unmount();
});
