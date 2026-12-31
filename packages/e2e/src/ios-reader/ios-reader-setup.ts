import { mkdir } from "node:fs/promises";
import type { TestProject } from "vitest/node";

import {
  acquireSimulatorSlot,
  reportSimulatorProgress,
} from "@zotlit/scripts/device-slot";

import { builtTestRun } from "./app-build.ts";
import { startBridge } from "./bridge.ts";
import type { DriverRequest } from "./ios-reader.ts";
import { pageFiles } from "./page-files.ts";
import type { Device } from "./simulator.ts";
import { bootSimulator, deviceOf, startDriver } from "./simulator.ts";

import { holdDevice } from "#device-hold.ts";
import { requireFocusedRun } from "#full-run.ts";
import { e2eResultsDir } from "#results-dir.ts";

declare module "vitest" {
  export interface ProvidedContext {
    iosReader: { origin: string; device: Device };
  }
}

const APP_START_MS = 240_000;
const QUIT_MS = 10_000;

function phase(what: string, start: number): void {
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  console.log(`iOS Reader: ${what} in ${seconds} s`);
  reportSimulatorProgress(what);
}

async function startSession(
  device: Device,
  evidence: string,
  signal: AbortSignal,
) {
  await using stack = new AsyncDisposableStack();
  let start = performance.now();
  const bridge = stack.use(await startBridge(await pageFiles()));
  phase("the page is built", start);

  start = performance.now();
  const testRun = await builtTestRun({ evidence, signal });
  phase("the app and the driver are ready", start);

  start = performance.now();
  const { udid } = stack.use(await bootSimulator(device, signal));
  phase(`the ${device} simulator booted`, start);

  start = performance.now();
  stack.use(
    startDriver({
      testRun,
      udid,
      origin: bridge.origin,
      evidence,
      quit: async () => {
        const request: DriverRequest = { quit: {} };
        return !("error" in (await bridge.ask("driver", request, QUIT_MS)));
      },
      onEnd: bridge.fail,
    }),
  );
  const giveUp = () => bridge.fail("The run ended before the app started");
  signal.addEventListener("abort", giveUp);
  const shown = await bridge.ask(
    "page",
    { source: "() => null" },
    APP_START_MS,
  );
  signal.removeEventListener("abort", giveUp);
  if ("error" in shown) throw new Error(shown.error);
  phase("the app shows its page", start);

  const { origin } = bridge;
  const running = stack.move();
  return {
    origin,
    [Symbol.asyncDispose]: () => running.disposeAsync(),
  };
}

export default async function setup(project: TestProject) {
  if (process.platform !== "darwin")
    throw new Error("The iOS Reader journeys need a Mac with Xcode.");
  const command = "pnpm --filter @zotlit/e2e ios-reader";
  requireFocusedRun(command, "src/ios-reader/<file>.ios.ts");
  const device = deviceOf(process.env.ZOTLIT_IOS_READER_DEVICE);
  const evidence = e2eResultsDir();
  await mkdir(evidence, { recursive: true });
  const hold = await holdDevice({
    command,
    device: "simulator",
    slotName: "Simulator Slot",
    acquire: acquireSimulatorSlot,
    start: (signal) => startSession(device, evidence, signal),
  });
  try {
    const session = await hold.started;
    if (!session) throw new Error("The hold started no session");
    project.provide("iosReader", { origin: session.origin, device });
  } catch (error) {
    await hold.end();
    throw error;
  }
  return hold.end;
}
