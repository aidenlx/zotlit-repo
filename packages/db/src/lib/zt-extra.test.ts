import { describe, expect, it } from "vitest";

import { parseItemExtra } from "./zt-extra.ts";

describe("parseItemExtra", () => {
  it.each([null, "", "   \n\t  "])("returns null for %j", (raw) => {
    expect(parseItemExtra(raw)).toBeNull();
  });

  it("keeps each line in order, blank lines and prose as text rows", () => {
    const raw = "DOI: 10.1/x\n\nsome free prose\nISBN: 978";
    const parsed = parseItemExtra(raw)!;

    expect(parsed.raw).toBe(raw);
    expect(String(parsed)).toBe(raw);
    expect(parsed.lines).toEqual([
      { raw: "DOI: 10.1/x", key: "DOI", value: "10.1/x" },
      { raw: "", key: null },
      { raw: "some free prose", key: null },
      { raw: "ISBN: 978", key: "ISBN", value: "978" },
    ]);
    expect(parsed.lines.map(String)).toEqual(raw.split("\n"));
  });

  it("keeps toString non-enumerable (clean spread / JSON)", () => {
    const parsed = parseItemExtra("DOI: 10.1/x")!;
    expect(Object.keys(parsed)).not.toContain("toString");
    expect(Object.keys(parsed.lines[0]!)).not.toContain("toString");
  });

  it.each([
    [
      "dotted, hyphenated and spaced keys",
      "tex.mendeley-tags: reliability,transport economics\nCitation Key: smith2024",
      {
        "tex.mendeley-tags": "reliability,transport economics",
        "Citation Key": "smith2024",
      },
    ],
    [
      "a value that holds more colons",
      "URL: https://x/a:b",
      { URL: "https://x/a:b" },
    ],
    ["= as a delimiter", "tex.ids = smith2024", { "tex.ids": "smith2024" }],
    [
      "Windows line ends",
      "DOI: 10.1/x\r\nISBN: 978",
      {
        DOI: "10.1/x",
        ISBN: "978",
      },
    ],
    [
      "spaces around the key and the value",
      "DOI  :   10.1/x  ",
      {
        DOI: "10.1/x",
      },
    ],
    [
      "keys that differ in letter case",
      "DOI: a\ndoi: b",
      {
        DOI: "a",
        doi: "b",
      },
    ],
    [
      "no pair from a line with no value",
      "DOI:\nISBN:   \ntitle: real",
      {
        title: "real",
      },
    ],
    ["no pair from a line that starts with a space", "  DOI: 10.1/x", {}],
  ])("reads %s", (_name, raw, fields) => {
    expect({ ...parseItemExtra(raw)!.fields }).toEqual(fields);
  });

  it("first occurrence wins in fields; all occurrences kept in lines", () => {
    const parsed = parseItemExtra(
      "tex.mendeley-tags: first\ntex.mendeley-tags: second",
    )!;
    expect(parsed.fields["tex.mendeley-tags"]).toBe("first");
    expect(parsed.lines).toMatchObject([
      { value: "first" },
      { value: "second" },
    ]);
  });

  it("treats Object prototype names as ordinary keys", () => {
    expect(parseItemExtra("toString: custom")!.fields["toString"]).toBe(
      "custom",
    );
    expect("toString" in parseItemExtra("DOI: 10.1/x")!.fields).toBe(false);
  });
});
