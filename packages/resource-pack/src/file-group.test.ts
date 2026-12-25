import { describe, expect, it } from "vitest";

import { decodeFileGroup, encodeFileGroup } from "./file-group.ts";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("file group", () => {
  it("gives back each file by its name, each with a buffer of its own", () => {
    const group = encodeFileGroup(
      new Map([
        ["cmaps/UniGB-UCS2-H.bcmap", bytes("gb")],
        ["standard_fonts/FoxitSymbol.pfb", bytes("symbol")],
        ["wasm/empty.wasm", new Uint8Array()],
      ]),
    );
    const files = decodeFileGroup(group);

    expect(
      Object.fromEntries(
        [...files].map(([name, file]) => [
          name,
          new TextDecoder().decode(file),
        ]),
      ),
    ).toEqual({
      "cmaps/UniGB-UCS2-H.bcmap": "gb",
      "standard_fonts/FoxitSymbol.pfb": "symbol",
      "wasm/empty.wasm": "",
    });
    expect(
      [...files.values()].every(
        (file) => file.byteLength === file.buffer.byteLength,
      ),
    ).toBe(true);
  });

  it("refuses a group that ends inside a file", () => {
    const group = encodeFileGroup(new Map([["a", bytes("abcdef")]]));
    expect(() => decodeFileGroup(group.subarray(0, -2))).toThrow(
      "The file group ends inside a",
    );
  });
});
