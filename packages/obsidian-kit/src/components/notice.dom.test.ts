import { act } from "preact/test-utils";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import { Notice } from "./notice.tsx";

it("exposes the message through its announcement role", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(createElement(Notice, { tone: "error" }, "Message")),
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Message",
    );
  } finally {
    root.unmount();
  }
});
