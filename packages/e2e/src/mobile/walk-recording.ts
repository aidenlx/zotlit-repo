import type { TimedStep } from "#walk/recording.ts";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  androidEnv,
  androidHome,
  SERIAL,
} from "@zotlit/scripts/android-emulator";

import { adb } from "./android.ts";

import { CAPTIONS, captions, VIDEO } from "#walk/recording.ts";

export const ANDROID_RAW_VIDEO = "recording.webm";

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
  readonly #before: number;

  constructor(out: string, startMs: number) {
    this.#out = out;
    this.#raw = join(out, ANDROID_RAW_VIDEO);
    adbSync(["shell", "settings", "put", "system", "show_touches", "1"]);
    adbSync(["shell", "settings", "put", "system", "pointer_location", "1"]);
    this.#before = performance.now();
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
    this.startMs = startMs + Math.round((performance.now() - this.#before) / 2);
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
    });
  }
}

export async function renderRecording({
  out,
  raw,
  startMs,
  steps,
  encode = ffmpeg,
}: {
  out: string;
  raw: string;
  startMs: number;
  steps: readonly TimedStep[];
  encode?: (cwd: string, args: string[]) => Promise<void>;
}): Promise<string> {
  writeFileSync(join(out, CAPTIONS), captions(steps, startMs));
  try {
    await encode(out, [
      "-i",
      ANDROID_RAW_VIDEO,
      "-vf",
      `subtitles=${CAPTIONS}:force_style='FontName=DejaVu Sans,FontSize=9,Alignment=2,BorderStyle=3,Outline=1,Shadow=0,MarginV=8'`,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "30",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      VIDEO,
    ]);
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
  const [command, commandArgs] = localFfmpeg()
    ? ["ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]]
    : (() => {
        const image = dockerImages()[0];
        if (!image)
          throw new Error(
            "No ffmpeg is on PATH and no local zotlit-e2e image has one, so the walk cannot write walk.mp4",
          );
        const uid = process.getuid?.() ?? 1000;
        const gid = process.getgid?.() ?? 1000;
        return [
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
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            ...args,
          ],
        ] as const;
      })();
  const encode = spawn(command, commandArgs, {
    stdio: ["ignore", "ignore", "inherit"],
  });
  const [code] = (await once(encode, "exit")) as [number | null];
  if (code !== 0)
    throw new Error(`ffmpeg could not write ${args.at(-1)} (exit ${code})`);
}
