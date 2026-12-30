import { describe, expect, it } from "vitest";

import { proxyOriginOf } from "./proxy.ts";

describe("proxyOriginOf", () => {
  it.each([
    ["127.0.0.1:7890", "http://127.0.0.1:7890"],
    [" https://proxy.example.edu:8443/ ", "https://proxy.example.edu:8443"],
    ["", null],
    ["socks5://127.0.0.1:1080", null],
    ["http://reader:secret@proxy.example.edu:8080", null],
    ["https://example.edu/proxy.pac", null],
  ])("reads %j as %j", (entered, address) => {
    expect(proxyOriginOf(entered)).toBe(address);
  });
});
