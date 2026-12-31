// @vitest-environment happy-dom
import type { App } from "obsidian";
import { render } from "preact";
import { act } from "preact/test-utils";
import type { ReactNode } from "react";
import { createElement as h, useState } from "react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import { TagsInput } from "@zotlit/ui";

import type { ChooserRow } from "./chooser-logic.ts";
import { chooserRowKey } from "./chooser-logic.ts";
import { Chooser, useChooserPage } from "./chooser.tsx";

import { editorApp } from "#__fixtures__/editor-app.ts";
import { pressTop } from "#__fixtures__/keymap.ts";
import { resetMockPlatform, setMockPlatform } from "#__mocks__/obsidian.ts";
import { AppContext } from "#app-context.ts";

vi.mock("obsidian", async (importOriginal) => ({
  ...(await importOriginal<typeof import("obsidian")>()),
  prepareFuzzySearch: (query: string) => (text: string) =>
    text.includes(query) ? { score: 0, matches: [] } : null,
}));

const ROWS: ChooserRow[] = [
  { value: "method", label: "method" },
  { value: "theory", label: "theory" },
  { value: "review", label: "review" },
];

let host: HTMLElement | null = null;
afterEach(() => {
  if (host) render(null, host);
  host?.remove();
  host = null;
});

function mount(
  app: App,
  {
    blocked,
    rows = ROWS,
    onValueChange = () => {},
  }: {
    blocked?: boolean;
    rows?: ChooserRow[];
    onValueChange?: (values: string[]) => void;
  } = {},
) {
  host = document.body.appendChild(document.createElement("div"));
  const list = h(Chooser.List<ChooserRow>, {
    groups: [{ items: rows }],
    label: "Tags",
    children: (row: ChooserRow) =>
      row.action
        ? h(Chooser.Action, { key: chooserRowKey(row), id: row.id }, row.label)
        : h(
            Chooser.Item,
            { key: chooserRowKey(row), value: row.value },
            row.label,
          ),
  });
  const ui: ReactNode = h(AppContext, {
    value: app,
    children: h(Chooser, {
      value: [],
      onValueChange,
      children: [
        h(Chooser.Trigger, { key: "trigger", blocked }, "Tags"),
        h(Chooser.Popup, {
          key: "popup",
          children: [
            h(Chooser.Input, {
              key: "input",
              placeholder: "Search",
              clearLabel: "Clear",
            }),
            list,
          ],
        }),
      ],
    }),
  });
  render(ui, host);
  const button = host.querySelector<HTMLButtonElement>("button")!;
  const popup = () => document.querySelector<HTMLElement>(".zt-chooser");
  const toggle = async (newState: "open" | "closed") => {
    if ((popup() !== null) === (newState === "open")) return;
    await act(() => {
      if (newState === "open") button.click();
      else
        document.body.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true }),
        );
    });
  };
  const field = () => popup()?.querySelector("input") ?? null;
  const options = () =>
    [...(popup()?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].map(
      (option) => option.textContent,
    );
  const highlighted = () =>
    popup()?.querySelector<HTMLElement>("[data-highlighted]")?.textContent ??
    null;
  return { popup, button, toggle, field, options, highlighted };
}

it("keeps a blocked trigger in the tab order and opens nothing on its press", async () => {
  const { button, popup } = mount(editorApp(), { blocked: true });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.disabled).toBe(false);
  await act(() => button.click());
  expect(popup()).toBeNull();
});

it("draws its rows only while the popup is open", async () => {
  const app = editorApp();
  const { toggle, field, options } = mount(app);
  expect(field()).toBeNull();
  expect(app.scopes).toHaveLength(0);
  await toggle("open");
  expect(options()).toEqual(["method", "theory", "review"]);
  expect(app.scopes).toHaveLength(2);
  await toggle("closed");
  expect(options()).toEqual([]);
  expect(app.scopes).toHaveLength(0);
});

it("opens again with an empty search, every row and no highlight", async () => {
  const app = editorApp();
  const { toggle, field, options, highlighted } = mount(app);
  await toggle("open");
  await act(() => {
    const input = field()!;
    input.value = "theory";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(options()).toEqual(["theory"]);
  expect(highlighted()).toBe("theory");
  await toggle("closed");

  await toggle("open");
  expect(field()!.value).toBe("");
  expect(field()!.getAttribute("aria-activedescendant")).toBeNull();
  expect(options()).toEqual(["method", "theory", "review"]);
  expect(highlighted()).toBeNull();
  expect(app.scopes).toHaveLength(2);
  await act(() => {
    pressKey(app.scopes.at(-1)!, "ArrowDown");
  });
  expect(highlighted()).toBe("method");
});

it("selects an item and runs an action through distinct options", async () => {
  const action = vi.fn();
  const onValueChange = vi.fn();
  const { popup, toggle } = mount(editorApp(), {
    rows: [
      { value: "action:clear", label: "Tagged item" },
      { value: "clear", label: "Other item" },
      { id: "clear", label: "Clear selection", action },
    ],
    onValueChange,
  });
  await toggle("open");
  const options = popup()!.querySelectorAll<HTMLElement>('[role="option"]');
  const item = options[0]!;
  const clear = options[2]!;

  await act(() => item.click());
  expect(onValueChange).toHaveBeenCalledWith(["action:clear"]);
  expect(action).not.toHaveBeenCalled();

  await act(() => clear.click());
  expect(action).toHaveBeenCalledOnce();
  expect(onValueChange).toHaveBeenCalledOnce();
  expect(item.id).toBeTruthy();
  expect(clear.id).toBeTruthy();
  expect(item.id).not.toBe(clear.id);
});

it("on a phone, opens a sheet that takes no keyboard, whose list hears the arrows before the sheet, and which a tap on the backdrop closes", async () => {
  setMockPlatform({ isMobile: true, isPhone: true });
  onTestFinished(resetMockPlatform);
  const app = editorApp();
  const { button, popup, field, highlighted } = mount(app);
  await act(() => button.click());
  expect(document.activeElement).not.toBe(field());
  expect(popup()!.contains(document.activeElement)).toBe(true);
  await act(() => {
    pressTop(app, { key: "ArrowDown" }, popup()!);
  });
  expect(highlighted()).toBe("method");

  await act(() =>
    document.querySelector<HTMLElement>(".suggestion-bg")!.click(),
  );
  await vi.waitFor(() => expect(popup()).toBeNull());
  expect(app.scopes).toHaveLength(0);
  expect(document.activeElement).toBe(button);
});

it("on a phone, a page holds a list with its own search, Back returns to every row of the root, and the dialog has the name of the title that shows", async () => {
  setMockPlatform({ isMobile: true, isPhone: true });
  onTestFinished(resetMockPlatform);
  const app = editorApp();
  const Title = ({ title }: { title: string }) =>
    h(Chooser.PageHeader, { title, backLabel: "Back", closeLabel: "Close" });
  const list = (label: string, rows: readonly ChooserRow[]) =>
    h(Chooser.List<ChooserRow>, {
      key: label,
      groups: [{ items: rows }],
      label,
      children: (row: ChooserRow) =>
        h(
          Chooser.Item,
          {
            key: chooserRowKey(row),
            value: row.value ?? "",
            id: row.value,
          },
          row.label,
        ),
    });
  function Root() {
    const { openPage } = useChooserPage();
    return [
      h("button", {
        key: "open",
        "data-open-tags": "",
        onClick: () => openPage("tags"),
      }),
      list("Display", [{ value: "sort", label: "sort" }]),
    ];
  }
  host = document.body.appendChild(document.createElement("div"));
  render(
    h(AppContext, {
      value: app,
      children: h(Chooser, {
        value: [],
        onValueChange: () => {},
        children: [
          h(Chooser.Trigger, { key: "trigger", "aria-label": "Open" }, "Tags"),
          h(Chooser.Popup, {
            key: "popup",
            children: [
              h(Title, { key: "title", title: "Display" }),
              h(Root, { key: "root" }),
              h(Chooser.Page, {
                key: "page",
                children: () => [
                  h(Title, { key: "title", title: "Tags" }),
                  h(Chooser.Input, {
                    key: "input",
                    placeholder: "Search",
                    clearLabel: "Clear",
                  }),
                  list("Tags", ROWS),
                ],
              }),
            ],
          }),
        ],
      }),
    }),
    host,
  );
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
  const options = () =>
    [...dialog().querySelectorAll<HTMLElement>(`[role="option"]`)].map(
      (el) => el.id,
    );
  await act(() => host!.querySelector("button")!.click());
  expect(dialog().getAttribute("aria-label")).toBe("Display");
  expect(options()).toEqual(["sort"]);

  await act(() =>
    dialog().querySelector<HTMLElement>("[data-open-tags]")!.click(),
  );
  expect(dialog().getAttribute("aria-label")).toBe("Tags");
  await act(() => {
    const input = dialog().querySelector("input")!;
    input.value = "theory";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(options()).toEqual(["theory"]);

  await act(() =>
    dialog().querySelector<HTMLElement>("[data-sheet-back]")!.click(),
  );
  expect(dialog().getAttribute("aria-label")).toBe("Display");
  expect(options()).toEqual(["sort"]);
});

it("on a phone, Enter in the tags field of a page adds each tag and keeps the focus", async () => {
  setMockPlatform({ isMobile: true, isPhone: true });
  onTestFinished(resetMockPlatform);
  const app = editorApp();
  let tags: readonly string[] = [];
  function OpenFilter() {
    const { openPage } = useChooserPage();
    return h("button", {
      "data-open-filter": "",
      onClick: () => openPage("filter"),
    });
  }
  function Tags() {
    const [value, setValue] = useState<string[]>([]);
    tags = value;
    return h(TagsInput.Root, {
      value,
      onValueChange: setValue,
      children: h(TagsInput.Input),
    });
  }
  host = document.body.appendChild(document.createElement("div"));
  render(
    h(AppContext, {
      value: app,
      children: h(Chooser, {
        value: [],
        onValueChange: () => {},
        children: [
          h(Chooser.Trigger, { key: "trigger" }, "Display"),
          h(Chooser.Popup, {
            key: "popup",
            children: [
              h(OpenFilter, { key: "open" }),
              h(Chooser.Page, { key: "page", children: () => h(Tags) }),
            ],
          }),
        ],
      }),
    }),
    host,
  );
  await act(() => host!.querySelector("button")!.click());
  await act(() =>
    document.querySelector<HTMLElement>("[data-open-filter]")!.click(),
  );
  const input = document.querySelector<HTMLInputElement>(
    "[data-chooser-page] input",
  )!;
  input.focus();
  for (const added of [["method"], ["method", "theory"]]) {
    await act(() => {
      input.value = added.at(-1)!;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(() => {
      pressTop(app, { key: "Enter" }, input);
    });
    expect(tags).toEqual(added);
    expect(document.activeElement).toBe(input);
  }
});

function pressKey(scope: unknown, key: string): unknown {
  const { handlers } = scope as {
    handlers: {
      modifiers: string[] | null;
      key: string | null;
      func: (event: KeyboardEvent) => unknown;
    }[];
  };
  return handlers
    .find(
      (handler) =>
        handler.key === key && (handler.modifiers?.length ?? 0) === 0,
    )
    ?.func(new KeyboardEvent("keydown", { key }));
}
