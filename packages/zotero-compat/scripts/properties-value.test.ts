import { describe, expect, it } from "vitest";

import { readPropertiesValue } from "./properties-value.ts";

const KEY = "date.daySuffixes";

describe("readPropertiesValue", () => {
  it("reads the value of a key with or without spaces around the separator", () => {
    expect(readPropertiesValue(`a=1\n${KEY}=er, , ,\n`, KEY, "fr")).toBe(
      "er, , ,",
    );
    expect(
      readPropertiesValue(`${KEY}     = st, nd, rd, th\r\n`, KEY, "en"),
    ).toBe("st, nd, rd, th");
    expect(readPropertiesValue(`${KEY}: ., ., ., .`, KEY, "de")).toBe(
      "., ., ., .",
    );
  });

  it("fails on a value continued on the next line", () => {
    expect(() =>
      readPropertiesValue(`${KEY}=st, nd,\\\n  rd, th`, KEY, "xx"),
    ).toThrow(/backslash/);
  });

  it("counts a key only at the start of a logical line, not inside a continued value or after a comment", () => {
    expect(
      readPropertiesValue(
        `other=one, \\\n  ${KEY}=not a key\n${KEY}=st, nd, rd, th`,
        KEY,
        "xx",
      ),
    ).toBe("st, nd, rd, th");
    expect(() =>
      readPropertiesValue(`other=one, \\\n  ${KEY}=not a key`, KEY, "xx"),
    ).toThrow(/no /);
    expect(readPropertiesValue(`# note \\\n${KEY}=er`, KEY, "fr")).toBe("er");
    expect(readPropertiesValue(`path=C:\\\\\n${KEY}=er`, KEY, "fr")).toBe("er");
  });

  it("fails on a key that the file holds twice, and on a missing key", () => {
    expect(() => readPropertiesValue(`${KEY}=a\n${KEY}=b`, KEY, "xx")).toThrow(
      /more than one/,
    );
    expect(() => readPropertiesValue("a=1", KEY, "xx")).toThrow(/no /);
  });
});
