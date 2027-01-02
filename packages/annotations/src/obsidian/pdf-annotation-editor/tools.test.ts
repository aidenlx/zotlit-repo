import { Exit, Schema } from "effect";
import { expect, expectTypeOf, it } from "vitest";

import type { SelectionTool, SizedTool } from "./tools.ts";
import {
  annotationToolColorsSchema,
  selectionToolOf,
  toolSizeSchema,
} from "./tools.ts";

it("commits a text selection under the armed ink tool as a highlight", () => {
  expectTypeOf<"ink">().not.toExtend<SelectionTool>();
  expect(selectionToolOf("ink")).toBe("highlight");
});

it("refuses stored tool colours for a tool it does not offer", () => {
  const decode = Schema.decodeUnknownExit(annotationToolColorsSchema);
  expect(Exit.isSuccess(decode({ ink: "#e56eee" }))).toBe(true);
  expect(Exit.isSuccess(decode({ pen: "#e56eee" }))).toBe(false);
  expect(Exit.isSuccess(decode({ ink: 1 }))).toBe(false);
});

it("reads a saved size as the nearest one that the tool offers", () => {
  const read = (tool: SizedTool, saved: readonly number[]) => {
    const decode = Schema.decodeUnknownSync(toolSizeSchema(tool));
    return saved.map((size) => decode(size));
  };
  expect(read("ink", [0.4, 6.5, 3.3, 40])).toEqual([0.5, 6.5, 3.5, 12]);
  expect(read("text", [2, 14, 20.4, 99])).toEqual([8, 14, 20, 48]);
});

it.each(["6", null, Number.NaN])("refuses %j as a saved size", (saved) => {
  const decode = Schema.decodeUnknownExit(toolSizeSchema("ink"));
  expect(Exit.isSuccess(decode(saved))).toBe(false);
});
