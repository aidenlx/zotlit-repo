import type { ComponentProps, MouseEvent } from "react";
import { isValidElement } from "react";
import { expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { NoteLink } from "./inline-content.tsx";

it("opens the note on a left or middle press, and leaves the context menu to Obsidian", () => {
  const opened: string[] = [];
  const link: unknown = NoteLink({
    linktext: "Note#One",
    aliased: false,
    links: {
      isUnresolved: () => false,
      open: (linktext) => opened.push(linktext),
    },
    children: "One",
  });
  if (!isValidElement<ComponentProps<"a">>(link))
    throw new Error("NoteLink drew no element");
  const { onClick, onAuxClick } = link.props;
  const taken = [
    { press: onClick, button: 0 },
    { press: onAuxClick, button: 1 },
    { press: onAuxClick, button: 2 },
  ].map(({ press, button }) => {
    const preventDefault = vi.fn();
    press?.(
      stubService<MouseEvent<HTMLAnchorElement>>("MouseEvent", {
        button,
        preventDefault,
      }),
    );
    return preventDefault.mock.calls.length > 0;
  });

  expect(taken).toEqual([true, true, false]);
  expect(opened).toEqual(["Note#One", "Note#One"]);
});
