import { act } from "preact/test-utils";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import { PaneState } from "./pane-state.tsx";

it("names a titled message by its heading", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(PaneState, {
        title: "Zotero not found",
        description: "Locate the data folder.",
      }),
    );
  });
  const section = container.querySelector("section")!;
  const heading = container.querySelector('[role="heading"]')!;
  expect(heading.getAttribute("aria-level")).toBe("2");
  expect(section.getAttribute("aria-labelledby")).toBe(heading.id);
  expect(heading.textContent).toBe("Zotero not found");
  root.unmount();
});

it("frames its children alone when no message is given", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(PaneState, null, createElement("p", null, "Empty")),
    );
  });
  const frame = container.firstElementChild!;
  expect(frame.hasAttribute("data-pane-state")).toBe(true);
  expect(frame.innerHTML).toBe("<p>Empty</p>");
  root.unmount();
});
