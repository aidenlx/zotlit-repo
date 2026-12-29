import type { ChildProcess } from "node:child_process";
import { access, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { launchZotero } from "@zotlit/scripts/zotero-profile";

import type { RdpClient } from "./rdp-client.ts";
import { connectWithRetry, findFreePort } from "./rdp-client.ts";

import { DEV_READY_FILE_NAME } from "#constant";

const DEV_DIR_NAME = ".zotero-dev";
const READY_POLL_ATTEMPTS = 120;
const READY_POLL_INTERVAL_MS = 250;

export interface SpawnZoteroOptions {
  root: string;
  binaryPath: string;
  profilePath?: string;
  dataDir?: string;
  devtools: boolean;
  detached?: boolean;
  stdio?: "inherit" | "ignore";
  signal: AbortSignal;
  onExit?: (error: Error) => void;
}

export interface ZoteroDevSession {
  child: ChildProcess;
  client: RdpClient;
  port: number;
  profilePath: string;
  readyPath: string;
  dataDir?: string;
}

export async function spawnZotero({
  root,
  binaryPath,
  profilePath: rawProfilePath,
  dataDir: rawDataDir,
  devtools,
  detached = false,
  stdio = "inherit",
  signal,
  onExit,
}: SpawnZoteroOptions): Promise<ZoteroDevSession> {
  signal.throwIfAborted();

  const { profilePath, dataDir } = await prepareDevProfile({
    root,
    profilePath: rawProfilePath,
    dataDir: rawDataDir,
  });
  const port = await findFreePort();
  const readyPath = join(profilePath, DEV_READY_FILE_NAME);
  await rm(readyPath, { force: true });
  const childStopped = Promise.withResolvers<never>();
  const child = launchZotero({
    binaryPath,
    profileDir: profilePath,
    dataDir,
    debuggerPort: port,
    devtools,
    detached,
    stdio,
  });

  const stopChild = (): void => {
    if (child.exitCode === null && !child.killed) {
      child.kill("SIGTERM");
    }
  };

  const onAbort = (): void => {
    stopChild();
  };
  signal.addEventListener("abort", onAbort, { once: true });

  child.once("error", (error) => {
    signal.removeEventListener("abort", onAbort);
    onExit?.(error);
    childStopped.reject(error);
  });

  child.once("exit", (code, exitSignal) => {
    signal.removeEventListener("abort", onAbort);
    const error = zoteroExitError(code, exitSignal);
    onExit?.(error);
    childStopped.reject(error);
  });

  try {
    const client = await Promise.race([
      connectWithRetry(port, { signal }),
      childStopped.promise,
    ]);

    return {
      child,
      client,
      port,
      profilePath,
      readyPath,
      ...(dataDir === undefined ? {} : { dataDir }),
    };
  } catch (error) {
    stopChild();
    throw error;
  }
}

export function resetCompanionReady(session: ZoteroDevSession): Promise<void> {
  return rm(session.readyPath, { force: true });
}

export async function waitForCompanionReady(
  session: ZoteroDevSession,
  signal: AbortSignal,
): Promise<void> {
  for (let attempt = 0; attempt < READY_POLL_ATTEMPTS; attempt++) {
    signal.throwIfAborted();
    const ready = await access(session.readyPath).then(
      () => true,
      () => false,
    );
    if (ready) return;
    await delay(READY_POLL_INTERVAL_MS, undefined, { signal });
  }
  throw new Error(
    `ZotLit companion did not finish startup in ${session.profilePath}`,
  );
}

interface PrepareDevProfileOptions {
  root: string;
  profilePath?: string;
  dataDir?: string;
}

async function prepareDevProfile({
  root,
  profilePath: rawProfilePath,
  dataDir: rawDataDir,
}: PrepareDevProfileOptions): Promise<{
  profilePath: string;
  dataDir?: string;
}> {
  const profilePath = rawProfilePath ?? join(root, DEV_DIR_NAME, "profile");
  const dataDir =
    rawDataDir ??
    (rawProfilePath === undefined
      ? join(root, DEV_DIR_NAME, "data")
      : undefined);

  if (dataDir !== undefined) {
    await mkdir(dataDir, { recursive: true });
  }

  return {
    profilePath,
    ...(dataDir === undefined ? {} : { dataDir }),
  };
}

export function resolveDevPath(root: string, rawPath: string): string {
  const expanded = rawPath.startsWith("~/")
    ? join(homedir(), rawPath.slice(2))
    : rawPath;

  return isAbsolute(expanded) ? expanded : resolve(root, expanded);
}

function zoteroExitError(
  code: number | null,
  signal: NodeJS.Signals | null,
): Error {
  const status =
    signal === null ? `exit code ${code ?? "unknown"}` : `signal ${signal}`;
  return new Error(`Zotero exited with ${status}`);
}
