import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import { ANDROID_RAW_VIDEO, renderRecording } from "./walk-recording.ts";

describe("the Android recording", () => {
  it("keeps the raw recording and names it when ffmpeg fails", async () => {
    const out = await mkdtemp(join(tmpdir(), "walk-raw-"));
    onTestFinished(() => rm(out, { recursive: true, force: true }));
    const raw = join(out, ANDROID_RAW_VIDEO);
    await writeFile(raw, "raw video");
    await expect(
      renderRecording({
        out,
        raw,
        startMs: 0,
        steps: [],
        encode: () => Promise.reject(new Error("ffmpeg broke")),
      }),
    ).rejects.toThrow(`ffmpeg broke The raw recording is kept at ${raw}.`);
    expect(existsSync(raw)).toBe(true);
  });

  it("removes the raw recording after a successful encode", async () => {
    const out = await mkdtemp(join(tmpdir(), "walk-raw-"));
    onTestFinished(() => rm(out, { recursive: true, force: true }));
    const raw = join(out, ANDROID_RAW_VIDEO);
    await writeFile(raw, "raw video");
    expect(
      await renderRecording({
        out,
        raw,
        startMs: 0,
        steps: [],
        encode: () => Promise.resolve(),
      }),
    ).toBe(join(out, "walk.mp4"));
    expect(existsSync(raw)).toBe(false);
  });
});
