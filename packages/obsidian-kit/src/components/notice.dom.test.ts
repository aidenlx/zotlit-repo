import { act } from "preact/test-utils";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import type { NoticeProps } from "./notice.tsx";
import { Notice } from "./notice.tsx";

async function roleOf(props: NoticeProps) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(Notice, props, "Message"));
  });
  const role = container.firstElementChild!.getAttribute("role");
  root.unmount();
  return role;
}

it("announces an error as an alert and other tones as a status", async () => {
  expect(await roleOf({ tone: "error" })).toBe("alert");
  expect(await roleOf({ tone: "warning" })).toBe("status");
  expect(await roleOf({ tone: "info" })).toBe("status");
});

it("takes the role a site gives, or none", async () => {
  expect(await roleOf({ tone: "error", announce: "status" })).toBe("status");
  expect(await roleOf({ tone: "warning", announce: "none" })).toBeNull();
});

it("draws the tone icon beside one body that holds the children of an outline", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(
        Notice,
        { variant: "outline", tone: "error" },
        createElement("p", null, "First"),
        createElement("p", null, "Second"),
      ),
    );
  });
  const box = container.firstElementChild!;
  expect(box.children).toHaveLength(2);
  expect(box.children[0]!.tagName.toLowerCase()).toBe("svg");
  expect(box.children[1]!.querySelectorAll("p")).toHaveLength(2);
  root.unmount();
});

it("puts the children of a plain notice straight in the box", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(Notice, { tone: "warning" }, "Message"));
  });
  const box = container.firstElementChild!;
  expect(box.querySelector("svg")).toBeNull();
  expect(box.textContent).toBe("Message");
  root.unmount();
});
