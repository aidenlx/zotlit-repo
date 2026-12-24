import { spawn, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";

import { parseSysmon } from "./report.ts";
import type { PhoneTransport } from "./transport.ts";

const PYMOBILEDEVICE3 = "pymobiledevice3==11.54.0";

const output = (command: string, args: readonly string[], timeout?: number) =>
  new Promise<{ readonly status: number | null; readonly stdout: string }>(
    (resolve, reject) => {
      const child = spawn(command, args, {
        stdio: ["ignore", "pipe", "inherit"],
        timeout,
      });
      let stdout = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.on("error", (cause) =>
        reject(
          new Error(
            `Could not run ${command} (${cause.message}). Install ${command}, or put it on PATH`,
            { cause },
          ),
        ),
      );
      child.on("close", (status) =>
        resolve({ status: child.killed ? null : status, stdout }),
      );
    },
  );

const pymobiledevice3 = (args: readonly string[], timeout?: number) =>
  output(
    "uv",
    [
      "run",
      "--no-project",
      "--with",
      PYMOBILEDEVICE3,
      "python",
      "-m",
      "pymobiledevice3",
      ...args,
    ],
    timeout,
  );

export function stop(group: number | undefined): void {
  try {
    if (group !== undefined && group !== 0) process.kill(-group);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "EPERM" && code !== "ESRCH") throw error;
  }
}

const RECORD_MS = 30_000;

const named = (ps: string) => {
  try {
    return Object.entries(
      JSON.parse(ps) as Record<string, { readonly ProcessName: string }>,
    )
      .filter(([, { ProcessName }]) =>
        ["DTServiceHub", "Obsidian"].includes(ProcessName),
      )
      .map(([pid, { ProcessName }]) => `${ProcessName} ${pid}`)
      .join("\n");
  } catch {
    return ps;
  }
};

const ended = (status: number | null) =>
  status === null
    ? `gave no answer in ${RECORD_MS / 1000} s`
    : `exited ${status}`;

export async function hangRecord(dir: string, what: string): Promise<string> {
  const at = Temporal.Now.instant().toString();
  const mac = spawnSync("pgrep", ["-fl", "pymobiledevice3"], {
    encoding: "utf8",
  }).stdout;
  const ps = await pymobiledevice3(["processes", "ps"], RECORD_MS);
  writeFileSync(join(dir, "hang-ps.json"), ps.stdout);
  const phone =
    ps.status === 0 ? named(ps.stdout) : `processes ps ${ended(ps.status)}`;
  const shot = await pymobiledevice3(
    ["developer", "dvt", "screenshot", join(dir, "hang-screen.png")],
    RECORD_MS,
  );
  const record = [
    `# Hang of Obsidian on the phone`,
    ``,
    `- Recorded at: ${at}`,
    `- ${what}`,
    `- Screenshot: ${shot.status === 0 ? "hang-screen.png" : ended(shot.status)}`,
    ``,
    `## Phone processes (pymobiledevice3 processes ps)`,
    ``,
    phone,
    ``,
    `## pymobiledevice3 commands on the Mac (pgrep -fl pymobiledevice3)`,
    ``,
    mac,
  ].join("\n");
  const path = join(dir, "hang.md");
  writeFileSync(path, record);
  return path;
}

export function iosTransport(repo: string): PhoneTransport {
  const scripts = join(repo, ".agents/skills/obsidian-debug-mobile/scripts");
  return {
    memory: "WebContent",
    host: async () =>
      process.env.PHONE_HOST ??
      Object.values(networkInterfaces())
        .flat()
        .find((address) => address?.family === "IPv4" && !address.internal)!
        .address,
    evaluate: (file, seconds) =>
      output(process.execPath, [
        join(scripts, "eval.mjs"),
        file,
        "--seconds",
        String(seconds),
      ]),
    relaunch: async () => {
      const launched = await output(process.execPath, [
        join(scripts, "relaunch.mjs"),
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
