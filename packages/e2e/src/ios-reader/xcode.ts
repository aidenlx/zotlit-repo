import { execFile, spawn } from "node:child_process";
import { openSync, closeSync } from "node:fs";
import { promisify } from "node:util";

const env = {
  DEVELOPER_DIR: "/Applications/Xcode.app/Contents/Developer",
  ...process.env,
};

export async function xcrun(
  args: readonly string[],
  signal?: AbortSignal,
): Promise<string> {
  const { stdout } = await promisify(execFile)("xcrun", args, { env, signal });
  return stdout;
}

/** Runs xcodebuild with its output in `logFile`. */
export function xcodebuild(
  args: readonly string[],
  {
    logFile,
    extraEnv = {},
    signal,
  }: {
    logFile: string;
    extraEnv?: Record<string, string>;
    signal?: AbortSignal;
  },
) {
  const log = openSync(logFile, "a");
  const child = spawn("xcrun", ["xcodebuild", ...args], {
    env: { ...env, ...extraEnv },
    stdio: ["ignore", log, log],
    signal,
  });
  closeSync(log);
  /** The exit code, or the signal that ended it. */
  const ended = new Promise<number | string>((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code, by) => resolve(code ?? by ?? "no exit code"));
  });
  return { child, ended };
}
