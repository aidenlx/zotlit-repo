import { act } from "preact/test-utils";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import { SearchInput } from "./search-input.tsx";

it("hands the field's key handler no key that an input method is composing", async () => {
  const keys: string[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(() =>
    root.render(
      <SearchInput
        value=""
        onChange={() => undefined}
        clearLabel="Clear"
        onKeyDown={(event) => keys.push(event.key)}
      />,
    ),
  );
  const input = container.querySelector("input")!;
  const press = (init: KeyboardEventInit) =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, ...init }),
    );

  press({ key: "Escape", isComposing: true });
  press({ key: "Enter", isComposing: true });
  press({ key: "Escape" });

  expect(keys).toEqual(["Escape"]);
  await act(() => root.unmount());
  container.remove();
});
