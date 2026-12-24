import { act } from "preact/test-utils";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import { useChooserPageText } from "./chooser.tsx";

type Save = (typed: string) => boolean;

function NameField({ saved, save }: { saved: string; save: Save }) {
  const [text, setText, commit] = useChooserPageText(saved, save);
  return (
    <input
      value={text}
      onInput={(event) => setText(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
  );
}

async function mount(save: Save) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const show = (saved: string) =>
    act(() => root.render(<NameField saved={saved} save={save} />));
  await show("Draft");
  const input = container.querySelector("input")!;
  input.focus();
  return { input, root, show };
}

function recorder(takes = true) {
  const saved: string[] = [];
  const save: Save = (typed) => {
    saved.push(typed);
    return takes;
  };
  return { saved, save };
}

function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("saves the text as typed when a key follows the input before its render", async () => {
  const { saved, save } = recorder();
  const { input, root } = await mount(save);

  type(input, "Reading list");
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );

  expect(saved).toEqual(["Reading list"]);
  await act(() => root.unmount());
});

it("saves the typed text as the page unmounts, which fires no blur", async () => {
  const { saved, save } = recorder();
  const { input, root } = await mount(save);

  await act(() => type(input, "Methods"));
  await act(() => root.unmount());

  expect(saved).toEqual(["Methods"]);
});

it("shows a new saved text in an untouched field, and saves nothing", async () => {
  const { saved, save } = recorder();
  const { input, root, show } = await mount(save);

  await show("Changed on disk");
  expect(input.value).toBe("Changed on disk");

  await act(() => input.blur());
  await act(() => root.unmount());
  expect(saved).toEqual([]);
});

it("keeps and saves the typed text when the saved text changes", async () => {
  const { saved, save } = recorder();
  const { input, root, show } = await mount(save);

  await act(() => type(input, "Methods"));
  await show("Changed on disk");
  expect(input.value).toBe("Methods");

  await act(() => input.blur());
  await act(() => root.unmount());
  expect(saved).toEqual(["Methods"]);
});

it("shows the saved text after the save takes the typed text", async () => {
  const { save } = recorder();
  const { input, root, show } = await mount(save);

  await act(() => type(input, " Methods "));
  await act(() => input.blur());
  await show("Methods");

  expect(input.value).toBe("Methods");
  await act(() => root.unmount());
});

it("keeps the typed text that the save refuses", async () => {
  const { save } = recorder(false);
  const { input, root, show } = await mount(save);

  await act(() => type(input, "Taken name"));
  await act(() => input.blur());
  await show("Changed on disk");

  expect(input.value).toBe("Taken name");
  await act(() => root.unmount());
});
