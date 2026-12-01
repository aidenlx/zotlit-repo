import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { autoTrimSchema, frontmatterFieldSchema } from "./constants.ts";

describe("stored frontmatter field", () => {
  const decode = Schema.decodeUnknownSync(frontmatterFieldSchema);
  const field = {
    key: " title ",
    expr: " zt.title ",
    merge: "replace",
    language: "liquid",
  };

  it("trims the key and the expression", () => {
    expect(decode(field)).toEqual({
      key: "title",
      expr: "zt.title",
      merge: "replace",
      language: "liquid",
    });
  });

  it.each([
    ["a blank key", { ...field, key: "  " }],
    ["a blank expression", { ...field, expr: "" }],
    ["an unknown merge strategy", { ...field, merge: "union" }],
    ["an unknown language", { ...field, language: "eta" }],
  ])("refuses %s", (_case, input) => {
    expect(() => decode(input)).toThrow();
  });
});

describe("stored auto-trim mode", () => {
  it.each([false, "nl", "slurp"])("accepts %j", (mode) => {
    expect(Schema.decodeUnknownSync(autoTrimSchema)(mode)).toBe(mode);
  });

  it.each([true, "both", null])("refuses %j", (mode) => {
    expect(() => Schema.decodeUnknownSync(autoTrimSchema)(mode)).toThrow();
  });
});
