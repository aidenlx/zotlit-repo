import type { TimedStep } from "#walk/recording.ts";
import { execFileSync } from "node:child_process";
import { existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  androidEnv,
  androidHome,
  SERIAL,
} from "@zotlit/scripts/android-emulator";

import { adb } from "./android.ts";

import {
  CAPTIONS,
  captions,
  encodeArgs,
  ffmpegArgs,
  runEncoder,
  VIDEO,
} from "#walk/recording.ts";

export const ANDROID_RAW_VIDEO = "recording.webm";

interface TapMark {
  at: number;
  x: number;
  y: number;
  durationMs: number;
}

let tapMarks: TapMark[] = [];
let recordingOrigin: number | undefined;

export function recordTap(x: number, y: number, durationMs = 400): void {
  if (recordingOrigin === undefined) return;
  tapMarks.push({ at: performance.now(), x, y, durationMs });
}

function resetTaps(origin: number): void {
  tapMarks = [];
  recordingOrigin = origin;
}

function tapOverlays(origin: number): string[] {
  return tapMarks.map(({ at, x, y, durationMs }) => {
    const start = Math.max(0, (at - origin) / 1000);
    const end = start + durationMs / 1000;
    const size = 20;
    return `drawbox=x=${Math.max(0, Math.round(x - size / 2))}:y=${Math.max(0, Math.round(y - size / 2))}:w=${size}:h=${size}:color=red@0.85:t=fill:enable='between(t,${start.toFixed(3)},${end.toFixed(3)})'`;
  });
}

function adbSync(args: readonly string[], timeoutMs = 20_000): string {
  return execFileSync(
    `${androidHome}/platform-tools/adb`,
    ["-s", SERIAL, ...args],
    { timeout: timeoutMs, env: androidEnv, encoding: "utf8" },
  );
}

export class AndroidRecording {
  readonly startMs: number;
  readonly #out: string;
  readonly #raw: string;
  readonly #origin: number;

  constructor(out: string, startMs: number) {
    this.#out = out;
    this.#raw = join(out, ANDROID_RAW_VIDEO);
    adbSync(["shell", "settings", "put", "system", "show_touches", "1"]);
    adbSync(["shell", "settings", "put", "system", "pointer_location", "1"]);
    adbSync(["shell", "settings", "put", "system", "show_password", "0"]);
    const before = performance.now();
    const reply = adbSync([
      "emu",
      "screenrecord",
      "start",
      "--time-limit",
      "14400",
      "--fps",
      "10",
      this.#raw,
    ]);
    if (reply.includes("KO:"))
      throw new Error(`The emulator did not start recording: ${reply.trim()}`);
    const elapsed = performance.now() - before;
    this.#origin = before + elapsed / 2;
    resetTaps(this.#origin);
    this.startMs = startMs + Math.round(elapsed / 2);
  }

  async stop(): Promise<void> {
    await adb(["emu", "screenrecord", "stop"]).catch(() => undefined);
    for (let attempt = 0; attempt < 100; attempt++) {
      if (!existsSync(this.#raw)) break;
      const before = statSync(this.#raw).size;
      await delay(100);
      if (statSync(this.#raw).size === before) break;
    }
  }

  async render(steps: readonly TimedStep[]): Promise<string> {
    await this.stop();
    return await renderRecording({
      out: this.#out,
      raw: this.#raw,
      startMs: this.startMs,
      steps,
      overlays: tapOverlays(this.#origin),
    });
  }
}

export async function renderRecording({
  out,
  raw,
  startMs,
  steps,
  overlays = [],
  encode = ffmpeg,
}: {
  out: string;
  raw: string;
  startMs: number;
  steps: readonly TimedStep[];
  overlays?: readonly string[];
  encode?: (cwd: string, args: string[]) => Promise<void>;
}): Promise<string> {
  writeFileSync(join(out, CAPTIONS), captions(steps, startMs));
  try {
    await encode(out, encodeArgs(ANDROID_RAW_VIDEO, VIDEO, overlays));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${reason} The raw recording is kept at ${raw}.`, {
      cause: error,
    });
  }
  rmSync(raw, { force: true });
  return join(out, VIDEO);
}

function localFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function dockerImages(): string[] {
  try {
    return execFileSync(
      "docker",
      ["image", "ls", "--format", "{{.Repository}}:{{.Tag}}", "zotlit-e2e"],
      { encoding: "utf8" },
    )
      .trim()
      .split("\n")
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function ffmpeg(cwd: string, args: string[]): Promise<void> {
  if (localFfmpeg()) {
    await runEncoder("ffmpeg", ffmpegArgs(args), cwd);
    return;
  }
  const image = dockerImages()[0];
  if (!image)
    throw new Error(
      "No ffmpeg is on PATH and no local zotlit-e2e image has one, so the walk cannot write walk.mp4",
    );
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  await runEncoder(
    "docker",
    [
      "run",
      "--rm",
      "--pull=never",
      "--network=none",
      "--user",
      `${uid}:${gid}`,
      "--entrypoint",
      "ffmpeg",
      "-v",
      `${cwd}:/work`,
      "-w",
      "/work",
      image,
      ...ffmpegArgs(args),
    ],
    cwd,
  );
}
