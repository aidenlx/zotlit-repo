import type { PaneType } from "obsidian";
import { Keymap } from "obsidian";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { OpenTarget } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";

import { ReaderLink } from "./table-layout.tsx";

interface LinkProps {
  href?: string;
  onClick(event: unknown): void;
  onAuxClick(event: unknown): void;
}

const pdf: OpenTarget = { kind: "attachment", attachmentKey: "ABCD2345g7" };

function link(target: OpenTarget) {
  const open = vi.fn<(target: OpenTarget, pane: PaneType | boolean) => void>();
  const element = ReaderLink({
    readers: { open },
    target,
    children: "Paper.pdf",
  }) as ReactElement<LinkProps>;
  return { props: element.props, open };
}

function press(init: { button: number; ctrlKey?: boolean }) {
  const event = { ...init, preventDefault: vi.fn() };
  return Object.assign(event, { nativeEvent: event });
}

describe("the reader link of a Table row", () => {
  it("links to the Zotero address of its target", () => {
    expect(link(pdf).props.href).toBe("zotero://open/groups/7/items/ABCD2345");
  });

  it("opens its target in the same tab on a click, and in the pane of a link's modifiers on Mod+click and middle click", () => {
    vi.spyOn(Keymap, "isModEvent").mockImplementation((event) =>
      event instanceof Object &&
      (("button" in event && event.button === 1) ||
        ("ctrlKey" in event && event.ctrlKey === true))
        ? "tab"
        : false,
    );
    const { props, open } = link(pdf);

    const click = press({ button: 0 });
    props.onClick(click);
    expect(click.preventDefault).toHaveBeenCalled();
    expect(open).toHaveBeenLastCalledWith(pdf, false);

    props.onClick(press({ button: 0, ctrlKey: true }));
    expect(open).toHaveBeenLastCalledWith(pdf, "tab");

    const middle = press({ button: 1 });
    props.onAuxClick(middle);
    expect(middle.preventDefault).toHaveBeenCalled();
    expect(open).toHaveBeenLastCalledWith(pdf, "tab");

    props.onAuxClick(press({ button: 2 }));
    expect(open).toHaveBeenCalledTimes(3);
  });
});
