import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { regex } from "@zotlit/config/regex";

import { xcodebuild, xcrun } from "./xcode.ts";

const PREFIX = "ZotLit Reader ";
const DEVICES = {
  iphone: { name: `${PREFIX}iPhone`, type: "iPhone-17" },
  ipad: { name: `${PREFIX}iPad`, type: "iPad-A16" },
} as const;
export type Device = keyof typeof DEVICES;

export function deviceOf(value: string | undefined): Device {
  const device = value || "iphone";
  if (!Object.hasOwn(DEVICES, device))
    throw new Error(
      `ZOTLIT_IOS_READER_DEVICE is ${device}, not ${Object.keys(DEVICES).join(" or ")}`,
    );
  return device as Device;
}

const PROBLEM = regex("error: -\\[Driver.Driver testDrive\\] : (?<problem>.*)");

interface Simulator {
  readonly name: string;
  readonly udid: string;
  readonly state: string;
}

async function simulators(): Promise<
  ReadonlyMap<string, readonly Simulator[]>
> {
  const { devices } = JSON.parse(
    await xcrun(["simctl", "list", "devices", "-j"]),
  ) as { devices: Record<string, Simulator[]> };
  return new Map(
    Object.entries(devices).map(([runtime, all]) => [
      runtime,
      all.filter(({ name }) => name.startsWith(PREFIX)),
    ]),
  );
}

/** Boots the simulator of this tool, and creates it at the first run with this SDK. */
export async function bootSimulator(
  device: Device,
  signal: AbortSignal,
): Promise<{ udid: string } & AsyncDisposable> {
  const { name, type } = DEVICES[device];
  const sdk = await xcrun(["--sdk", "iphonesimulator", "--show-sdk-version"]);
  const runtime = `com.apple.CoreSimulator.SimRuntime.iOS-${sdk.trim().replaceAll(".", "-")}`;
  const all = await simulators();
  // A run that got SIGKILL leaves its simulator, with the app and the driver that would answer this run.
  for (const { udid, state } of [...all.values()].flat())
    if (state !== "Shutdown") await xcrun(["simctl", "shutdown", udid]);
  const udid =
    all.get(runtime)?.find((simulator) => simulator.name === name)?.udid ??
    (
      await xcrun([
        "simctl",
        "create",
        name,
        `com.apple.CoreSimulator.SimDeviceType.${type}`,
        runtime,
      ])
    ).trim();
  const shutdown = async () => {
    await xcrun(["simctl", "shutdown", udid]);
  };
  try {
    await xcrun(["simctl", "bootstatus", udid, "-b"], signal);
  } catch (error) {
    await shutdown().catch(() => undefined);
    throw error;
  }
  return { udid, [Symbol.asyncDispose]: shutdown };
}

/** Starts the one XCUITest session of the run. It launches the app, and performs gestures until its end. */
export function startDriver({
  testRun,
  udid,
  origin,
  evidence,
  quit,
  onEnd,
}: {
  testRun: string;
  udid: string;
  origin: string;
  evidence: string;
  /** Asks the driver to end its test, and tells if it answered. */
  quit: () => Promise<boolean>;
  onEnd: (reason: string) => void;
}): AsyncDisposable {
  const logFile = join(evidence, "xcodebuild-driver.log");
  const { child, ended } = xcodebuild(
    [
      "test-without-building",
      "-xctestrun",
      testRun,
      "-destination",
      `id=${udid}`,
      "-collect-test-diagnostics",
      "never",
      "-resultBundlePath",
      join(evidence, "driver.xcresult"),
    ],
    { logFile, extraEnv: { TEST_RUNNER_ORIGIN: origin } },
  );
  const over = ended.then(
    async (code) => {
      const problem = PROBLEM.exec(await readFile(logFile, "utf8"));
      onEnd(
        `The XCUITest driver ended with ${problem?.groups.problem ?? code}; see ${logFile}`,
      );
    },
    (error: unknown) =>
      onEnd(`The XCUITest driver did not start: ${String(error)}`),
  );
  return {
    [Symbol.asyncDispose]: async () => {
      if (!(await quit())) child.kill("SIGKILL");
      await over;
    },
  };
}
