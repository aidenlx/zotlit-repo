import { readFile, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  acquireDesktopSlotOrExit,
  EXIT_ADMISSION_BLOCKED,
  SILENCE_LIMIT_MS,
} from "@zotlit/scripts/desktop-slot";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import { desktopStage } from "./desktop-stage.ts";
import { loadGateOf } from "./load-gate.ts";
import { installPageProbe } from "./page-probe.ts";
import { phoneStage } from "./phone-stage.ts";
import type { Cell, DeviceChoice, DeviceName, Side } from "./plan.ts";
import {
  cellName,
  COOL_SECONDS,
  DEVICES,
  deviceNameOf,
  PAPERS,
} from "./plan.ts";
import type { Ground, Measured } from "./scenarios.ts";
import { probe, RUN } from "./scenarios.ts";
import type { BuildFolder, DeviceVersion, Stage } from "./stage.ts";
import type { CellResult, Visit } from "./verdict.ts";

export interface Job {
  readonly plans: Ground["plans"];
  readonly device: DeviceChoice;
  readonly cells: readonly Cell[];
  readonly order: readonly Side[];
  readonly coolMsByDevice: Readonly<Partial<Record<DeviceName, number>>>;
  readonly builds: Record<Side, BuildFolder>;
  readonly papers: readonly string[];
  readonly maxLoad: number;
  readonly scratch: string;
  readonly result: string;
}

export interface SessionResult {
  readonly plans: Ground["plans"];
  readonly iosSerial: string | undefined;
  readonly version: DeviceVersion;
  readonly cells: readonly CellResult[];
}

const load = () => loadavg()[0]!;
const started = performance.now();
const say = (message: string) =>
  console.log(
    `${((performance.now() - started) / 1000).toFixed(0).padStart(4)} s  ${message}`,
  );

const COOL_SHARE = 1.04;
const COOL_STEP_MS = 3000;

function coolDown(stage: Stage, coolMs: number) {
  const loops: number[] = [];
  const startLoopMs: number[] = [];
  let left = COOL_SECONDS * 1000;
  const cool = async (): Promise<void> => {
    for (;;) {
      const loop = await probe<number>(stage, "loopMs");
      loops.push(loop);
      if (loop <= coolMs * COOL_SHARE || left <= 0) {
        startLoopMs.push(loop);
        return;
      }
      left -= COOL_STEP_MS;
      await delay(COOL_STEP_MS);
    }
  };
  return { loops, startLoopMs, cool };
}

async function visit(
  stage: Stage,
  ground: Omit<Ground, "stage">,
): Promise<{ visit: Omit<Visit, "startLoopMs">; raw: Measured["raw"] }> {
  const { cell, side } = ground;
  const origin = () => stage.eval<number>("performance.timeOrigin");
  const before = { load: load(), loop: await probe<number>(stage, "loopMs") };
  const page = await origin();
  const reloaded = async () => Math.abs((await origin()) - page) > 1000;
  const measured = await RUN[cell.scenario]({ ...ground, stage }).catch(
    async (error: unknown): Promise<Measured> => {
      if (!(await reloaded())) throw error;
      return { samples: {}, gestures: 0, lost: 0, raw: [] };
    },
  );
  const { samples, gestures, lost, raw } = measured;
  const isReloaded = await reloaded();
  if (isReloaded) await stage.eval(`(${installPageProbe.toString()})()`);
  return {
    visit: {
      side,
      samples,
      gestures,
      lost,
      load: [before.load, load()],
      loopMs: [before.loop, await probe<number>(stage, "loopMs")],
      reloaded: isReloaded,
    },
    raw,
  };
}

async function run(job: Job): Promise<void> {
  const { cells, order, builds, papers, scratch } = job;
  using _slot =
    job.device === "desktop"
      ? await acquireDesktopSlotOrExit({
          cwd: await getWorkspaceRoot(import.meta.dirname),
          command: "reader-bench",
          silenceMs: SILENCE_LIMIT_MS.measureQuery,
        })
      : undefined;
  const busy = loadGateOf(job)?.refusal(load());
  if (busy) {
    console.error(`reader-bench: ${busy}`);
    process.exitCode = EXIT_ADMISSION_BLOCKED;
    return;
  }
  const used = new Set<string>(cells.map(({ paper }) => PAPERS[paper].file));
  const files = papers.filter((paper) => used.has(basename(paper)));
  await using held = new AsyncDisposableStack();
  const stage: Stage =
    job.device === "desktop"
      ? held.use(await desktopStage(scratch, files))
      : await phoneStage(await getWorkspaceRoot(import.meta.dirname), files);

  const visits = new Map<string, Visit[]>();
  let version: DeviceVersion | undefined;
  let coolMs: number | undefined;
  for (const side of order) {
    await stage.load(builds[side]);
    version ??= await stage.version();
    const device = deviceNameOf(job.device, version.model);
    say(`${side} build ${builds[side].commit} is ready`);
    await stage.eval(`(${installPageProbe.toString()})()`);
    const hz =
      DEVICES[device].hz ??
      Math.round(1000 / (await probe<number>(stage, "frameMs")));
    coolMs ??=
      job.coolMsByDevice[device] ?? (await probe<number>(stage, "loopMs"));
    for (const cell of cells) {
      const name = cellName(cell);
      const { loops, startLoopMs, cool } = coolDown(stage, coolMs);
      const { visit: measured, raw } = await visit(stage, {
        plans: job.plans,
        cell,
        side,
        hz,
        cool,
      });
      const seen: Visit = { ...measured, startLoopMs };
      const all = [...(visits.get(name) ?? []), seen];
      visits.set(name, all);
      await writeFile(
        `${job.result}.${name.replaceAll("/", "-")}.${all.length}.raw.json`,
        JSON.stringify(raw),
      );
      const result: SessionResult = {
        plans: job.plans,
        iosSerial: process.env.PYMOBILEDEVICE3_UDID,
        version,
        cells: [...visits].map(([each, kept]) => ({
          cell: each,
          visits: kept,
        })),
      };
      await writeFile(job.result, JSON.stringify(result));
      const stroke = job.plans[name];
      if (stroke)
        say(
          `${name}, ${side}: travel ${stroke.travelPx.toFixed(2)} px per stroke, stop below ${stroke.stopPx.toFixed(2)} px`,
        );
      say(
        `${name}, ${side}: ${seen.gestures - seen.lost} of ${seen.gestures} gestures, load ${seen.load.map((value) => value.toFixed(1)).join(" to ")}${seen.reloaded ? ", the page reloaded" : ""}${loops.length > 0 ? `, fixed CPU loop ${loops.map((ms) => ms.toFixed(0)).join(" ")} ms` : ""}`,
      );
    }
  }
}

const { job } = await yargs(hideBin(process.argv))
  .command("$0 <job>", "Run one hold of mise run reader-bench", (y) =>
    y.positional("job", { type: "string", demandOption: true }),
  )
  .strict()
  .version(false)
  .parse();
await run(JSON.parse(await readFile(String(job), "utf8")) as Job);
