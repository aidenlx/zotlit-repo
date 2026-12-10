import { DateTime, Schema } from "effect";
import { describe, expect, it } from "vitest";

import { publishedOn } from "./shared.ts";

const decode = Schema.decodeUnknownSync(publishedOn);

describe("publishedOn", () => {
  it("keeps a quoted YYYY-MM-DD day", () => {
    expect(decode("2026-10-11")).toBe("2026-10-11");
  });

  it("reads the date that YAML gives for an unquoted day", () => {
    const yamlDate = DateTime.toDateUtc(
      DateTime.makeUnsafe("2026-10-11T00:00:00Z"),
    );
    expect(decode(yamlDate)).toBe("2026-10-11");
  });

  it.each(["2026-13-01", "11 Oct 2026", 20261011])("refuses %s", (value) => {
    expect(() => decode(value)).toThrow(/YYYY-MM-DD/u);
  });
});
