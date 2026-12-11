import { describe, expect, it } from "vitest";

import { DeviceSlot, metaText } from "./papers-layout.tsx";

describe("the meta line of a paper row", () => {
  it("names the first three authors and marks the rest with et al.", () => {
    expect(
      metaText({
        creatorLine: {
          shortNames: ["Lovelace", "Turing", "Hopper"],
          fullNames: ["Ada Lovelace", "Alan Turing", "Grace Hopper"],
          count: 1000,
        },
        "date.year": 2020,
        publicationTitle: "Nature",
      }),
    ).toBe("Lovelace, Turing, Hopper et al. · 2020 · Nature");
  });

  it("names every author when three or fewer share the role", () => {
    expect(
      metaText({
        creatorLine: {
          shortNames: ["WHO", "Turing"],
          fullNames: ["WHO", "Alan Turing"],
          count: 2,
        },
      }),
    ).toBe("WHO, Turing");
  });
});

it("draws no device slot in a paper row of a host with no files on the device", () => {
  expect(DeviceSlot({ files: undefined, itemKey: "ABCD2345" })).toBeNull();
});
