import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import { reportDesktopProgress } from "@zotlit/scripts/desktop-slot";
import { reportEmulatorProgress } from "@zotlit/scripts/device-slot";

import type { MessageIndex, Step, Typed } from "./emit.ts";
import { indexMessages, stepLine } from "./emit.ts";
import { WalkError } from "./locator.ts";
import type { TimedStep } from "./recording.ts";
import { Recording, VIDEO } from "./recording.ts";
import { sessionSocket } from "./socket.ts";
import * as walk from "./walk.ts";
import type { ZoteroWalkRequest } from "./zotero-request.ts";

export type Request =
  | { verb: "ping" | "steps" | "stop" | "drop" }
  | { verb: "look"; within?: string }
  | { verb: "shot"; name: string }
  | { verb: "eval"; expression: string }
  | (Step & { value?: string })
  | ZoteroWalkRequest;

export interface WalkSource {
  commit: string;
  copy: string;
  build?: Record<string, string>;
  flags?: Record<string, string>;
}

export type Reply =
  | { ok: true; text: string; file?: string }
  | { ok: false; error: string; kind?: string };

export interface StepRecord {
  n: number;
  step: Step;
  line: string;
  startMs: number;
  endMs: number;
  shot: string;
}

export interface WalkRecording {
  readonly startMs: number;
  render(steps: readonly TimedStep[]): Promise<string>;
}

export interface WalkDriver {
  click: typeof walk.click;
  doubleClick: typeof walk.doubleClick;
  rightClick: typeof walk.rightClick;
  hover: typeof walk.hover;
  fill: typeof walk.fill;
  type: typeof walk.type;
  press: typeof walk.press;
  command: typeof walk.command;
  open: typeof walk.open;
  reload: typeof walk.reload;
  sees: typeof walk.sees;
  gone: typeof walk.gone;
  zoteroClick: typeof walk.zoteroClick;
  zoteroDoubleClick: typeof walk.zoteroDoubleClick;
  zoteroRightClick: typeof walk.zoteroRightClick;
  zoteroSees: typeof walk.zoteroSees;
  zoteroGone: typeof walk.zoteroGone;
  zoteroType: typeof walk.zoteroType;
  zoteroPress: typeof walk.zoteroPress;
  zoteroSnapshot: typeof walk.zoteroSnapshot;
  zoteroScreenshot: typeof walk.zoteroScreenshot;
  snapshot: typeof walk.snapshot;
  screenshot: typeof walk.screenshot;
  prepare?: (request: Request) => Promise<void>;
  recording?: (out: string, startMs: number) => WalkRecording;
}

export interface SessionOptions {
  vaultId: string;
  out: string;
  hostOut: string;
  messagesFile: string;
  record: boolean;
  source: WalkSource | null;
  driver?: WalkDriver;
}

function typed(text: Typed, value: string | undefined): string | walk.Secret {
  if (typeof text === "string") return text;
  if (value === undefined)
    throw new Error(`No value for the secret ${text.secret}`);
  return { secret: text.secret, value };
}

function act(
  driver: WalkDriver,
  vaultId: string,
  { value, ...step }: Step & { value?: string },
): Promise<walk.Acted> {
  switch (step.verb) {
    case "fill":
      return driver.fill(vaultId, step.loc, typed(step.text, value));
    case "type":
      return driver.type(vaultId, typed(step.text, value));
    case "press":
      return driver.press(vaultId, step.chord);
    case "command":
      return driver.command(vaultId, step.id);
    case "open":
      return driver.open(vaultId, step.path);
    case "reload":
      return driver.reload(vaultId);
    case "zoteroType":
      return driver.zoteroType(vaultId, step.text);
    case "zoteroPress":
      return driver.zoteroPress(vaultId, step.chord);
    default:
      return driver[step.verb](vaultId, step.loc);
  }
}

const defaultRecording = (out: string, startMs: number) =>
  new Recording(out, startMs);
const defaultDriver: WalkDriver = {
  ...walk,
  recording: defaultRecording,
};

function formatLook(
  windows: readonly {
    window: string;
    rows: readonly {
      role: string;
      name: string;
      element: string;
      leaf: string | null;
    }[];
  }[],
): string {
  return windows
    .map(
      ({ window, rows }) =>
        `# ${window}\n${rows
          .filter((row) => row.name !== "")
          .map(
            (row) =>
              `${row.role} "${row.name}" ${row.element}${
                row.leaf ? ` in ${row.leaf}` : ""
              }`,
          )
          .join("\n")}`,
    )
    .join("\n");
}

export class WalkSession {
  readonly steps: StepRecord[] = [];
  readonly startedAt = Temporal.Now.instant().epochMilliseconds;
  readonly #clock = performance.now();
  readonly #options: SessionOptions;
  readonly #driver: WalkDriver;
  readonly #messages: MessageIndex;
  readonly #recording: WalkRecording | undefined;
  #surface: "obsidian" | "zotero" | null = null;
  async #front(surface: "obsidian" | "zotero"): Promise<void> {
    if (surface === "obsidian") {
      if (this.#surface === "zotero")
        await walk.raiseMainWindow(this.#options.vaultId);
      this.#surface = "obsidian";
      return;
    }
    this.#surface = "zotero";
  }
  constructor(options: SessionOptions) {
    this.#options = options;
    this.#driver = options.driver ?? defaultDriver;
    this.#messages = indexMessages(
      JSON.parse(readFileSync(options.messagesFile, "utf8")) as Record<
        string,
        unknown
      >,
    );
    mkdirSync(join(options.out, "steps"), { recursive: true });
    mkdirSync(join(options.out, "shots"), { recursive: true });
    const makeRecording = this.#driver.recording ?? defaultRecording;
    this.#recording = options.record
      ? makeRecording(options.out, Math.round(performance.now() - this.#clock))
      : undefined;
  }
  #host(file: string): string {
    return join(this.#options.hostOut, file);
  }
  #save(): void {
    writeFileSync(
      join(this.#options.out, "steps.json"),
      `${JSON.stringify(
        {
          startedAt: this.startedAt,
          source: this.#options.source,
          recordingStartMs: this.#recording?.startMs ?? null,
          steps: this.steps,
        },
        null,
        2,
      )}\n`,
    );
    writeFileSync(
      join(this.#options.out, "steps.ts"),
      `${this.steps.map((record) => record.line).join("\n")}\n`,
    );
  }
  async #step(request: Step & { value?: string }): Promise<Reply> {
    const { value: _value, ...step } = request;
    const startMs = Math.round(performance.now() - this.#clock);
    const zoteroStep = step.verb.startsWith("zotero");
    // Before the step: a step that fails can already have raised Zotero.
    await this.#front(zoteroStep ? "zotero" : "obsidian");
    const acted = await act(this.#driver, this.#options.vaultId, request);
    const n = this.steps.length + 1;
    const shot = join(
      "steps",
      `${String(n).padStart(2, "0")}-${step.verb}.png`,
    );
    writeFileSync(
      join(this.#options.out, shot),
      await this.#driver.screenshot(acted),
    );
    const line = stepLine(request, this.#messages);
    this.steps.push({
      n,
      step,
      line,
      startMs,
      endMs: Math.round(performance.now() - this.#clock),
      shot,
    });
    this.#save();
    return { ok: true, text: line, file: this.#host(shot) };
  }
  async handle(request: Request): Promise<Reply> {
    reportDesktopProgress(`walk ${request.verb}`);
    reportEmulatorProgress(`walk ${request.verb}`);
    try {
      await this.#driver.prepare?.(request);
      switch (request.verb) {
        case "ping":
          return {
            ok: true,
            text: `walk session of vault ${this.#options.vaultId}`,
          };
        case "steps":
          return {
            ok: true,
            text: this.steps.map((record) => record.line).join("\n"),
          };
        case "drop": {
          const dropped = this.steps.pop();
          if (!dropped) return { ok: false, error: "No step to drop" };
          rmSync(join(this.#options.out, dropped.shot), { force: true });
          this.#save();
          return { ok: true, text: `dropped: ${dropped.line}` };
        }
        case "stop": {
          this.#save();
          const lines = [`${this.steps.length} steps`];
          if (this.#recording) {
            await this.#recording.render(this.steps);
            lines.push(`video: ${this.#host(VIDEO)}`);
          }
          return {
            ok: true,
            text: lines.join("\n"),
            file: this.#host("steps.ts"),
          };
        }
        case "look":
          return {
            ok: true,
            text: formatLook(
              await this.#driver.snapshot(
                this.#options.vaultId,
                request.within,
              ),
            ),
          };
        case "zoteroLook":
          return {
            ok: true,
            text: formatLook(
              await this.#driver.zoteroSnapshot(
                this.#options.vaultId,
                request.within,
              ),
            ),
          };
        case "shot": {
          const file = join(
            "shots",
            `${request.name.replaceAll(/[^\w.-]/g, "_")}.png`,
          );
          const windows = await walk.vaultWindows(this.#options.vaultId);
          writeFileSync(
            join(this.#options.out, file),
            await this.#driver.screenshot(
              windows.find((w) => w.kind === "main")!,
            ),
          );
          return { ok: true, text: "saved", file: this.#host(file) };
        }
        case "zoteroShot": {
          const file = join(
            "shots",
            `${request.name.replaceAll(/[^\w.-]/g, "_")}.png`,
          );
          await this.#front("zotero");
          writeFileSync(
            join(this.#options.out, file),
            await this.#driver.zoteroScreenshot(this.#options.vaultId, {
              raise: true,
            }),
          );
          return { ok: true, text: "saved", file: this.#host(file) };
        }
        case "eval": {
          const value = await walk.evalIn(
            this.#options.vaultId,
            request.expression,
          );
          return {
            ok: true,
            text:
              typeof value === "string"
                ? value
                : (JSON.stringify(value, null, 1) ?? "undefined"),
          };
        }
        default:
          return await this.#step(request);
      }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        ...(error instanceof WalkError ? { kind: error.kind } : {}),
      };
    }
  }
}

export async function serve(
  session: WalkSession,
  onStop: () => Promise<void>,
): Promise<void> {
  const socketPath = sessionSocket();
  rmSync(socketPath, { force: true });
  const { promise: stopped, resolve: stop } = Promise.withResolvers<void>();
  const server = createServer((socket) => {
    const chunks: Buffer[] = [];
    socket.on("data", (chunk) => {
      chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString();
      if (!body.endsWith("\n")) return;
      const request = JSON.parse(body) as Request;
      void (async () => {
        let reply = await session.handle(request);
        if (request.verb === "stop" && reply.ok) {
          await onStop();
          reply = { ...reply };
        }
        socket.end(`${JSON.stringify(reply)}\n`);
        if (request.verb === "stop") stop();
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  await stopped;
  server.close();
  rmSync(socketPath, { force: true });
}
