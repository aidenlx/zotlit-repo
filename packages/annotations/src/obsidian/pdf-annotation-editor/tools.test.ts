import { Exit, Schema } from "effect";
import { expect, expectTypeOf, it } from "vitest";

import type { SelectionTool } from "./tools.ts";
import {
  annotationToolColorsSchema,
  inkWidthSchema,
  selectionToolOf,
  textFontSizeSchema,
} from "./tools.ts";

it("commits a text selection under the armed ink tool as a highlight", () => {
  expectTypeOf<"ink">().not.toExtend<SelectionTool>();
  expect(selectionToolOf("ink")).toBe("highlight");
});

it("refuses a stored ink width outside the offered steps", () => {
  expect(Exit.isSuccess(Schema.decodeUnknownExit(inkWidthSchema)(4))).toBe(
    false,
  );
  expect(Exit.isSuccess(Schema.decodeUnknownExit(inkWidthSchema)("2"))).toBe(
    false,
  );
  expect(Exit.isSuccess(Schema.decodeUnknownExit(inkWidthSchema)(0.5))).toBe(
    false,
  );
  expect(Exit.isSuccess(Schema.decodeExit(inkWidthSchema)(0.4))).toBe(true);
});

it("refuses stored tool colours for a tool it does not offer", () => {
  const decode = Schema.decodeUnknownExit(annotationToolColorsSchema);
  expect(Exit.isSuccess(decode({ ink: "#e56eee" }))).toBe(true);
  expect(Exit.isSuccess(decode({ pen: "#e56eee" }))).toBe(false);
  expect(Exit.isSuccess(decode({ ink: 1 }))).toBe(false);
});

it("refuses a stored text font size outside the offered steps", () => {
  expect(Exit.isSuccess(Schema.decodeUnknownExit(textFontSizeSchema)(16))).toBe(
    false,
  );
  expect(
    Exit.isSuccess(Schema.decodeUnknownExit(textFontSizeSchema)("14")),
  ).toBe(false);
  expect(Exit.isSuccess(Schema.decodeExit(textFontSizeSchema)(24))).toBe(true);
});
