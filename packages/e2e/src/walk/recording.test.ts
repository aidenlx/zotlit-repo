import { describe, expect, it } from "vitest";

import { captions, encodeArgs } from "./recording.ts";

describe("captions", () => {
  it("shows each step from its start until the next step starts, and the last one for three seconds", () => {
    expect(
      captions(
        [
          {
            n: 1,
            step: { verb: "command", id: "zotlit:open-library-view" },
            startMs: 1500,
            endMs: 1700,
          },
          {
            n: 2,
            step: {
              verb: "click",
              loc: { role: "button", name: "Show steps" },
            },
            startMs: 4250,
            endMs: 4600,
          },
        ],
        500,
      ),
    ).toBe(
      [
        "1",
        "00:00:01,000 --> 00:00:03,750",
        "1. command zotlit:open-library-view",
        "",
        "2",
        "00:00:03,750 --> 00:00:07,100",
        '2. click button "Show steps"',
        "",
      ].join("\n"),
    );
  });
});

describe("encodeArgs", () => {
  it("burns the captions in when the walk has steps", () => {
    expect(
      encodeArgs("raw.mkv", "walk.mp4", { captioned: true }).join(" "),
    ).toContain("subtitles=steps.srt");
  });

  it("leaves the subtitles filter out of a walk with no steps, since ffmpeg cannot open an empty steps.srt", () => {
    expect(
      encodeArgs("raw.mkv", "walk.mp4", { captioned: false }),
    ).not.toContain("-vf");
  });
});
