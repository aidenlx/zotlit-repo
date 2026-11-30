import { describe, expect, it } from "vitest";

import {
  parseRendererLog,
  parseRendererTick,
  probeAnswer,
} from "./android-probe.ts";

const meminfo = (pss: number, rss: number, swap: number) =>
  `           TOTAL PSS:    ${pss}            TOTAL RSS:   ${rss}       TOTAL SWAP PSS:     ${swap}`;

describe("the memory samples of the Android WebView renderers", () => {
  it("reads PSS, RSS, swap PSS and the RSS high-water mark of each renderer", () => {
    const tick = [
      "== 4617",
      meminfo(17_988, 110_192, 5612),
      "VmHWM:\t  117988 kB",
      "== 8198",
      meminfo(402_000, 520_000, 31_000),
      "VmHWM:\t  555528 kB",
    ].join("\r\n");
    expect(parseRendererTick(tick)).toEqual([
      {
        pid: 4617,
        pssKiB: 17_988,
        rssKiB: 110_192,
        swapPssKiB: 5612,
        hwmKiB: 117_988,
      },
      {
        pid: 8198,
        pssKiB: 402_000,
        rssKiB: 520_000,
        swapPssKiB: 31_000,
        hwmKiB: 555_528,
      },
    ]);
  });

  it("skips a renderer that ended between the list and its meminfo", () => {
    const tick = [
      "== 4617",
      "No process found for: 4617",
      "grep: /proc/4617/status: No such file or directory",
      "== 8198",
      meminfo(402_000, 520_000, 31_000),
    ].join("\n");
    expect(parseRendererTick(tick)).toEqual([
      {
        pid: 8198,
        pssKiB: 402_000,
        rssKiB: 520_000,
        swapPssKiB: 31_000,
        hwmKiB: null,
      },
    ]);
  });

  it("gives PSS plus swap PSS as the footprint of each logged sample", () => {
    const log = [
      `100 ${JSON.stringify({ pid: 8198, pssKiB: 1024, swapPssKiB: 512, rssKiB: 4096, hwmKiB: 5000 })}`,
      "101 not json",
      `102 ${JSON.stringify({ pid: 8198, rssKiB: 4096 })}`,
    ].join("\n");
    expect(parseRendererLog(log)).toEqual([
      { at: 100_000, pid: 8198, bytes: 1536 * 1024 },
    ]);
  });
});

describe("the answer of an evaluation on the Android page", () => {
  const origin = 1_796_037_117_163.5;

  it("waits while the expression runs", () => {
    expect(probeAnswer({ probe: { done: false }, origin }, origin)).toBeNull();
  });

  it("gives the value or the error with the exit codes of the iOS evaluation", () => {
    expect(
      probeAnswer({ probe: { done: true, value: "started" }, origin }, origin),
    ).toEqual({ status: 0, stdout: "started" });
    expect(
      probeAnswer(
        { probe: { done: true, error: "TypeError: x" }, origin },
        origin,
      ),
    ).toEqual({ status: 1, stdout: "ERROR TypeError: x" });
  });

  it("reports a reload when the page origin changed or the probe is gone", () => {
    expect(
      probeAnswer({ probe: { done: false }, origin: origin + 5000 }, origin)
        ?.status,
    ).toBe(3);
    expect(probeAnswer({ probe: null, origin }, origin)?.status).toBe(3);
  });
});
