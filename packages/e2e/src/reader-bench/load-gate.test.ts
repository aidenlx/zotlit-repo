import { describe, expect, it } from "vitest";

import { loadGateOf } from "./load-gate.ts";

import { BUSY_LOAD_LIMIT } from "#startup-record.ts";

const PHONES = ["ios", "iphone", "ipad", "pixel"] as const;

describe("loadGateOf", () => {
  it.each(PHONES)("starts a run on the %s at a load of 13.8", (device) => {
    const gate = loadGateOf({ device, maxLoad: BUSY_LOAD_LIMIT });
    expect(gate?.refusal(13.8)).toBeUndefined();
  });

  it("starts a desktop run below a load of 6 and refuses it from 6, with the reason and the scope", () => {
    const gate = loadGateOf({ device: "desktop", maxLoad: BUSY_LOAD_LIMIT });
    expect(gate?.refusal(5.9)).toBeUndefined();
    expect(gate?.refusal(6)).toMatch(
      /load average is 6\.0.*runs on this Mac.*A phone or iPad run starts at any load/,
    );
  });

  it("ends the verdict and --store under a raised limit for a desktop run alone", () => {
    const givesNoVerdict = (device: "desktop" | (typeof PHONES)[number]) =>
      loadGateOf({ device, maxLoad: 20 })?.givesNoVerdict ?? false;
    expect([givesNoVerdict("desktop"), ...PHONES.map(givesNoVerdict)]).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
  });
});
