import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { Reply, Request } from "./session.ts";
import { androidWalkSocket, WALK_SOCKET_ENV } from "./socket.ts";
import { WALK_ENV } from "./walk-mode.ts";

export function requestSocket(
  socketPath: string,
  request: Request,
  timeoutMs = 5_000,
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`The walk session at ${socketPath} did not answer`));
    }, timeoutMs);
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    socket.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    socket.on("end", () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString()) as Reply);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    socket.write(`${JSON.stringify(request)}\n`);
  });
}

export interface AndroidStarted {
  launcher: number;
  vault: string;
  socket: string;
}

export const ANDROID_SESSION_ENDED =
  "The Android walk session ended: its Emulator Slot Lease ended or the run stopped. Run mise run walk start --android again.";

export function isAndroidAlive(launcher: number): boolean {
  try {
    process.kill(launcher, 0);
    return true;
  } catch {
    return false;
  }
}

export function isSocketGoneError(stderr: string): boolean {
  return /ECONNREFUSED|ENOENT|connect/i.test(stderr);
}

export async function startAndroidWalk({
  root,
  results,
  log,
  logFile,
}: {
  root: string;
  results: string;
  log: number;
  logFile: string;
}): Promise<AndroidStarted> {
  const socket = androidWalkSocket(root);
  const launcher = spawn(
    "pnpm",
    ["--filter", "@zotlit/e2e", "mobile", "src/mobile/walk.mobile.ts"],
    {
      cwd: root,
      detached: true,
      stdio: ["ignore", log, log],
      env: {
        ...process.env,
        [WALK_ENV]: "1",
        ZOTLIT_E2E_RESULTS: results,
        [WALK_SOCKET_ENV]: socket,
      },
    },
  );
  let exited = false;
  let exitCode: number | null = null;
  let spawnError: Error | undefined;
  launcher.on("error", (error) => {
    spawnError = error;
    exited = true;
  });
  launcher.on("exit", (code) => {
    exited = true;
    exitCode = code;
  });
  launcher.unref();
  const pid = launcher.pid;
  if (pid === undefined)
    throw new Error(`The Android walk did not start: ${String(spawnError)}`);
  console.log(
    `Starting the Android emulator; the log is ${join(results, "launcher.log")}`,
  );
  for (;;) {
    if (!exited) {
      try {
        const reply = await requestSocket(socket, { verb: "ping" }, 2_000);
        if (reply.ok)
          return {
            launcher: pid,
            vault: reply.text.replace(/^walk session of vault /, ""),
            socket,
          };
      } catch {
        // The session socket is not listening yet.
      }
    }
    if (exited) {
      const text = readFileSync(logFile, "utf8").trimEnd();
      const tail = text.split("\n").slice(-8).join("\n");
      if (exitCode === 75 || /Exit 75|blocked by the Emulator Slot/.test(text))
        throw new Error(
          `The Android walk did not start: the emulator is busy.\n${tail}`,
        );
      throw new Error(
        `The Android walk ended before it opened:\n${tail || String(spawnError)}`,
      );
    }
    await delay(500);
  }
}

export async function stopAndroidWalk({
  launcher,
  socket,
}: {
  launcher: number;
  socket: string;
}): Promise<"stopped" | "ended"> {
  const alive = () => isAndroidAlive(launcher);
  let outcome: "stopped" | "ended" = "stopped";
  if (!alive()) {
    process.stderr.write(`${ANDROID_SESSION_ENDED}\n`);
    outcome = "ended";
  } else {
    try {
      const reply = await requestSocket(socket, { verb: "stop" }, 300_000);
      if (reply.ok) process.stdout.write(`${reply.text}\n`);
      else process.stderr.write(`${reply.error}\n`);
      if (reply.ok && reply.file) console.log(`file: ${reply.file}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!alive() || isSocketGoneError(message)) {
        process.stderr.write(`${ANDROID_SESSION_ENDED}\n`);
        outcome = "ended";
      } else {
        process.stderr.write(
          `The walk session did not answer stop: ${message}\n`,
        );
      }
    }
  }
  for (let waited = 0; alive() && waited < 300; waited++) await delay(1000);
  return outcome;
}
