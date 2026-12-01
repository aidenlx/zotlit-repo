import { spawn } from "node:child_process";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";

import { parseSysmon } from "./report.ts";
import type { PhoneTransport } from "./transport.ts";

const PYMOBILEDEVICE3 = "pymobiledevice3==11.54.0";

const device = (args: readonly string[]) =>
  new Promise<{ readonly status: number | null; readonly stdout: string }>(
    (resolve) => {
      const child = spawn(
        "uv",
        ["run", "--no-project", "--with", PYMOBILEDEVICE3, "python", ...args],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      let stdout = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.on("close", (status) => resolve({ status, stdout }));
    },
  );

const pymobiledevice3 = (args: readonly string[]) =>
  device(["-m", "pymobiledevice3", ...args]);

export function stop(group: number | undefined): void {
  try {
    if (group !== undefined && group !== 0) process.kill(-group);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "EPERM" && code !== "ESRCH") throw error;
  }
}

export function iosTransport(repo: string): PhoneTransport {
  const evalScript = join(
    repo,
    ".agents/skills/obsidian-debug/mobile/ios-eval.py",
  );
  return {
    memory: "WebContent",
    lock: join(tmpdir(), "zotlit-phone-search.lock"),
    host: async () =>
      process.env.PHONE_HOST ??
      Object.values(networkInterfaces())
        .flat()
        .find((address) => address?.family === "IPv4" && !address.internal)!
        .address,
    evaluate: (file, seconds) => device([evalScript, file, String(seconds)]),
    relaunch: async () => {
      const launched = await pymobiledevice3([
        "developer",
        "dvt",
        "launch",
        "--userspace",
        "--kill-existing",
        "md.obsidian",
      ]);
      if (launched.status !== 0)
        throw new Error(
          `The relaunch of Obsidian on the phone exited ${launched.status}`,
        );
    },
    monitor: (log, seconds) => {
      const monitor = spawn(
        "sh",
        [
          "-c",
          `uv run --no-project --with ${PYMOBILEDEVICE3} python -m pymobiledevice3 developer dvt sysmon process monitor threshold 0 --userspace --key name --key pid --key physFootprint --duration ${seconds * 1000} 2>&1 | while IFS= read -r line; do printf '%s %s\\n' "$(/bin/date +%s)" "$line"; done > ${JSON.stringify(log)}`,
        ],
        { stdio: "ignore", detached: true },
      );
      return { stop: () => stop(monitor.pid) };
    },
    samples: parseSysmon,
    close: async () => undefined,
  };
}
