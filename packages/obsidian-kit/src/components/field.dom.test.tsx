import { act } from "preact/test-utils";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import { Chooser } from "./chooser.tsx";

it("wraps a stacked control in its label, with the error after the label text", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <Chooser.PageField label="Name" description="Bad" invalid>
        <input />
      </Chooser.PageField>,
    );
  });
  const label = container.firstElementChild!;
  expect(label.tagName).toBe("LABEL");
  expect(label.querySelector("input")).not.toBeNull();
  expect(label.textContent).toBe("NameBad");
  root.unmount();
});

it("names an inline control by the label id and keeps it out of a label", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <Chooser.PageField label="Show" inline labelId="show-label">
        <span aria-labelledby="show-label" />
      </Chooser.PageField>,
    );
  });
  const row = container.firstElementChild!;
  expect(row.tagName).toBe("DIV");
  expect(row.querySelector("label")).toBeNull();
  expect(row.querySelector("#show-label")?.textContent).toBe("Show");
  root.unmount();
});
