import { act } from "preact/test-utils";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import { useChooserPageText } from "./chooser.tsx";

function NameField({ save }: { save: (typed: string) => void }) {
  const [text, setText, commit] = useChooserPageText("Draft", save);
  return (
    <input
      value={text}
      onInput={(event) => setText(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
  );
}

async function mount(save: (typed: string) => void) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(() => root.render(<NameField save={save} />));
  return { input: container.querySelector("input")!, root };
}

function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("saves the text as typed when a key follows the input before its render", async () => {
  const saved: string[] = [];
  const { input, root } = await mount((typed) => saved.push(typed));

  type(input, "Reading list");
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );

  expect(saved).toEqual(["Reading list"]);
  await act(() => root.unmount());
});

it("saves the typed text again as the page unmounts, which fires no blur", async () => {
  const saved: string[] = [];
  const { input, root } = await mount((typed) => saved.push(typed));

  await act(() => type(input, "Methods"));
  await act(() => root.unmount());

  expect(saved).toEqual(["Methods"]);
});
