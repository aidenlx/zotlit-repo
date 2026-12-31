import type { ReactNode } from "react";
import { isValidElement } from "react";
import { expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";

import { citationElement } from "./present.ts";

const drawn = vi.hoisted((): { flow: ReactNode } => ({ flow: null }));
vi.mock("react-dom/client", () => ({
  createRoot: () => ({
    render: (flow: ReactNode) => {
      drawn.flow = flow;
    },
  }),
}));

const span = stubService<HTMLSpanElement>("Span", {
  classList: stubService<DOMTokenList>("DOMTokenList", { add: () => {} }),
  hasChildNodes: () => true,
});
const doc = stubService<Document>("Document", {
  win: stubService<Document["win"]>("Window", { createSpan: () => span }),
});

function serialsIn(node: ReactNode): ReactNode[] {
  if (Array.isArray(node)) return node.flatMap(serialsIn);
  if (!isValidElement<{ className?: string; children?: ReactNode }>(node))
    return [];
  const { className, children } = node.props;
  return className === themeHook.entrySerial ? [children] : serialsIn(children);
}

it("draws the entry serials of a citation where its note-class style has the note", () => {
  const drawnSerials = (serials: readonly number[]) => {
    citationElement(doc, {
      text: {
        content: [
          { t: "Str", c: "Doe" },
          { t: "Note", c: [{ t: "Para", c: [{ t: "Str", c: "Jane Doe." }] }] },
        ],
        citations: [],
      },
      serials,
    });
    return serialsIn(drawn.flow);
  };

  expect(drawnSerials([1, 2])).toEqual(["1,2"]);
  expect(drawnSerials([2])).toEqual(["2"]);
});
