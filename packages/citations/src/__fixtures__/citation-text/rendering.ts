import { vi } from "vitest";

import * as renderer from "#obsidian/pandoc/inline-content.tsx";

export function recordInlineRenders() {
  const renders = vi.spyOn(renderer, "renderInlineContent");
  return {
    latest(element: Element | null | undefined) {
      return renders.mock.calls.findLast(([target]) => target === element)?.[1]
        .nodes;
    },
    in(root: Element) {
      return [
        ...new Map(
          renders.mock.calls.filter(([target]) => root.contains(target)),
        ).values(),
      ].map(({ nodes }) => nodes);
    },
    get count() {
      return renders.mock.calls.length;
    },
    [Symbol.dispose]() {
      renders.mockRestore();
    },
  };
}
