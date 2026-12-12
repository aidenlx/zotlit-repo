import { describe, expect, it } from "vitest";

import { dataSize, storageUsageWords } from "./storage-usage.ts";

describe("dataSize", () => {
  it("shows sizes in decimal units, 1 GB as 10^9 bytes", () => {
    expect([2e9, 1_073_741_824, 340e6, 1500].map(dataSize)).toEqual([
      "2 GB",
      "1.1 GB",
      "340 MB",
      "1.5 kB",
    ]);
  });
});

describe("storageUsageWords", () => {
  it.each([
    { usedBytes: 0, used: "0 kB", left: "25 GB", room: "space" },
    { usedBytes: 151_000, used: "151 kB", left: "25 GB", room: "space" },
    {
      usedBytes: 12_500_000_000,
      used: "12.5 GB",
      left: "12.5 GB",
      room: "space",
    },
    {
      usedBytes: 22_499_999_999,
      used: "22.5 GB",
      left: "2.5 GB",
      room: "space",
    },
    {
      usedBytes: 22_500_000_000,
      used: "22.5 GB",
      left: "2.5 GB",
      room: "near",
    },
    {
      usedBytes: 24_800_000_000,
      used: "24.8 GB",
      left: "200 MB",
      room: "near",
    },
    { usedBytes: 24_999_000_000, used: "25 GB", left: "1 MB", room: "near" },
    { usedBytes: 25_000_000_000, used: "25 GB", left: "0 kB", room: "full" },
    { usedBytes: 25_400_000_000, used: "25.4 GB", left: "0 kB", room: "full" },
  ] as const)(
    "words $usedBytes bytes of 25 GB as the account site does: $used used, $left left, $room",
    ({ usedBytes, ...words }) => {
      expect(storageUsageWords(usedBytes, 25_000_000_000)).toEqual({
        limit: "25 GB",
        ...words,
      });
    },
  );
});
