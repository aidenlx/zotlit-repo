import type { MouseEvent } from "react";
import { expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { noteLinkPress } from "./inline-content.tsx";

it("opens the note on a left or middle press, and leaves the context menu to Obsidian", () => {
  const opened: string[] = [];
  const press = noteLinkPress("Note#One", (linktext) => opened.push(linktext));
  const taken = [0, 1, 2].map((button) => {
    const preventDefault = vi.fn();
    press(stubService<MouseEvent>("MouseEvent", { button, preventDefault }));
    return preventDefault.mock.calls.length > 0;
  });

  expect(taken).toEqual([true, true, false]);
  expect(opened).toEqual(["Note#One", "Note#One"]);
});
