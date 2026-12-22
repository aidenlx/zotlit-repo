import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { frontmatterFieldSchema } from "./constants.ts";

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

  it.each([["a blank key", { ...field, key: "  " }]])(
    "refuses %s",
    (_case, input) => {
      expect(() => decode(input)).toThrow();
    },
  );
});
