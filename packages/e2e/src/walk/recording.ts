import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Step, Typed } from "./emit.ts";
import type { Loc } from "./locator.ts";
import { showLoc } from "./locator.ts";

export interface TimedStep {
  n: number;
  step: Step;
  startMs: number;
  endMs: number;
}

export const RAW_VIDEO = "recording.mkv";
export const VIDEO = "walk.mp4";
export const CAPTIONS = "steps.srt";

const HOLD_LAST_MS = 3000;

function describe(loc: Loc): string {
  if (typeof loc === "string") return loc;
  const name =
    loc.name ?? loc.text ?? loc.label ?? loc.placeholder ?? loc.textIncludes;
  const parts = [
    loc.role,
    name === undefined ? undefined : `"${name}"`,
    loc.sel,
  ].filter((part) => part !== undefined);
  return parts.length > 0 ? parts.join(" ") : showLoc(loc);
}

function typed(text: Typed): string {
  return typeof text === "string" ? `"${text}"` : `the secret ${text.secret}`;
}

function target(step: Step): string {
  switch (step.verb) {
    case "fill":
      return `${describe(step.loc)} with ${typed(step.text)}`;
    case "type":
    case "zoteroType":
      return typed(step.text);
    case "press":
    case "zoteroPress":
      return step.chord;
    case "command":
      return step.id;
    case "open":
      return step.path;
    case "reload":
      return "the window";
    default:
      return describe(step.loc);
  }
}

const ZOTERO_VERBS = {
  zoteroClick: "click",
  zoteroDoubleClick: "dblclick",
  zoteroRightClick: "rightclick",
  zoteroSees: "sees",
  zoteroGone: "gone",
  zoteroType: "type",
  zoteroPress: "press",
} as const;

export function stepLabel({ n, step }: Pick<TimedStep, "n" | "step">): string {
  const zotero = ZOTERO_VERBS[step.verb as keyof typeof ZOTERO_VERBS];
  const verb = zotero === undefined ? step.verb : `zotero ${zotero}`;
  return `${n}. ${verb} ${target(step)}`;
}

function srtTime(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const pad = (value: number, size = 2) => String(value).padStart(size, "0");
  const hours = pad(Math.floor(total / 3_600_000));
  const minutes = pad(Math.floor(total / 60_000) % 60);
  const seconds = pad(Math.floor(total / 1000) % 60);
  return `${hours}:${minutes}:${seconds},${pad(total % 1000, 3)}`;
}

export function captions(
  steps: readonly TimedStep[],
  offsetMs: number,
): string {
  return steps
    .map((record, index) => {
      const start = record.startMs - offsetMs;
      const next = steps[index + 1];
      const end = next
        ? next.startMs - offsetMs
        : record.endMs - offsetMs + HOLD_LAST_MS;
      return `${record.n}\n${srtTime(start)} --> ${srtTime(end)}\n${stepLabel(record)}\n`;
    })
    .join("\n");
}

export class Recording {
  readonly #ffmpeg: ChildProcess;
  readonly #out: string;
  readonly startMs: number;
  constructor(out: string, startMs: number) {
    this.#out = out;
    this.startMs = startMs;
    this.#ffmpeg = spawn(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "x11grab",
        "-framerate",
        "10",
        "-i",
        process.env.DISPLAY ?? ":99",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "28",
        "-y",
        join(out, RAW_VIDEO),
      ],
      { stdio: ["pipe", "ignore", "inherit"] },
    );
  }
  async stop(): Promise<void> {
    if (this.#ffmpeg.exitCode !== null) return;
    const exited = once(this.#ffmpeg, "exit");
    this.#ffmpeg.stdin!.end("q");
    await exited;
  }
  async render(steps: readonly TimedStep[]): Promise<string> {
    await this.stop();
    writeFileSync(join(this.#out, CAPTIONS), captions(steps, this.startMs));
    await runEncoder(
      "ffmpeg",
      ffmpegArgs(encodeArgs(RAW_VIDEO, VIDEO, { captioned: steps.length > 0 })),
      this.#out,
    );
    return join(this.#out, VIDEO);
  }
}

const CAPTION_STYLE =
  "FontName=DejaVu Sans,FontSize=9,Alignment=2,BorderStyle=3,Outline=1,Shadow=0,MarginV=8";

export function encodeArgs(
  input: string,
  output: string,
  {
    captioned,
    overlays = [],
  }: { captioned: boolean; overlays?: readonly string[] },
): string[] {
  const filters = [
    ...(captioned
      ? [`subtitles=${CAPTIONS}:force_style='${CAPTION_STYLE}'`]
      : []),
    ...overlays,
  ];
  return [
    "-i",
    input,
    ...(filters.length > 0 ? ["-vf", filters.join(",")] : []),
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
    output,
  ];
}

export function ffmpegArgs(args: string[]): string[] {
  return ["-hide_banner", "-loglevel", "error", "-y", ...args];
}

export async function runEncoder(
  command: string,
  args: string[],
  cwd: string,
): Promise<void> {
  const encode = spawn(command, args, {
    cwd,
    stdio: ["ignore", "ignore", "inherit"],
  });
  const [code] = (await once(encode, "exit")) as [number | null];
  if (code !== 0)
    throw new Error(`ffmpeg could not write ${args.at(-1)} (exit ${code})`);
}
