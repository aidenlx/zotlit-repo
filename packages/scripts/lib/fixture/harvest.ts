import type { ChildProcess } from "node:child_process";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";

import { getZoteroBinary, resolveZoteroApp } from "./paired-zotero.ts";
import type { SchemaVersions } from "./pristine.ts";
import { readSchemaVersions } from "./pristine.ts";

import { isErrnoException } from "#errno";
import { createZoteroProfile, launchZotero } from "#zotero-profile";

export interface PristineZotero extends SchemaVersions {
  version: string;
}

const INIT_TIMEOUT_MS = 300_000;
const POLL_INTERVAL_MS = 1_000;
const QUIET_POLLS = 8;
const SHUTDOWN_TIMEOUT_MS = 30_000;
const SHUTDOWN_POLL_MS = 100;

export async function harvestPristineZotero(
  outputDir: string,
): Promise<PristineZotero> {
  const work = await mkdtemp(join(tmpdir(), "zotlit-harvest-"));
  try {
    const profileDir = join(work, "profile");
    const dataDir = join(work, "data");
    await mkdir(dataDir);
    createZoteroProfile(profileDir);
    const zotero = launchZotero({
      binaryPath: getZoteroBinary(await resolveZoteroApp()),
      profileDir,
      dataDir,
      detached: true,
    });
    try {
      await waitForInitialization(zotero, dataDir);
    } finally {
      await quitZotero(zotero);
    }

    const databasePath = join(dataDir, "zotero.sqlite");
    const pristine = compact(databasePath);
    await copyFile(databasePath, join(outputDir, "zotero.sqlite"));
    await cp(join(dataDir, "styles"), join(outputDir, "styles"), {
      recursive: true,
    });
    return pristine;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function waitForInitialization(
  zotero: ChildProcess,
  dataDir: string,
): Promise<void> {
  const deadline = performance.now() + INIT_TIMEOUT_MS;
  let exited = false;
  zotero.once("exit", () => {
    exited = true;
  });

  let previous: string | null = null;
  let quiet = 0;
  while (performance.now() < deadline) {
    if (exited) {
      throw new Error("Zotero exited before it finished initializing.");
    }
    const current = await readWriteSignature(dataDir);
    quiet = current !== null && current === previous ? quiet + 1 : 0;
    if (quiet >= QUIET_POLLS) return;
    previous = current;
    await delay(POLL_INTERVAL_MS);
  }
  throw new Error(
    `Zotero did not finish initializing within ${INIT_TIMEOUT_MS / 1000} seconds.`,
  );
}

async function readWriteSignature(dataDir: string): Promise<string | null> {
  const styles = await readdir(join(dataDir, "styles")).catch(() => []);
  if (styles.length === 0) return null;

  const sizes = await Promise.all(
    ["zotero.sqlite", "zotero.sqlite-wal"].map((name) =>
      stat(join(dataDir, name)).then(
        (stats) => `${stats.size}@${stats.mtimeMs}`,
        () => null,
      ),
    ),
  );
  return sizes.includes(null) ? null : sizes.join(" ");
}

export async function quitZotero(zotero: ChildProcess): Promise<void> {
  const group = zotero.pid;
  if (process.platform === "win32" || group === undefined) {
    await quitProcess(zotero);
    return;
  }
  if (!signalGroup(group, "SIGTERM")) return;
  if (await groupEnds(group, performance.now() + SHUTDOWN_TIMEOUT_MS)) return;
  signalGroup(group, "SIGKILL");
  await groupEnds(group, Number.POSITIVE_INFINITY);
}

function signalGroup(group: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-group, signal);
    return true;
  } catch (error) {
    if (isErrnoException(error, "ESRCH")) return false;
    if (isErrnoException(error, "EPERM")) return true;
    throw error;
  }
}

async function groupEnds(group: number, deadline: number): Promise<boolean> {
  while (performance.now() < deadline) {
    if (!signalGroup(group, 0)) return true;
    await delay(SHUTDOWN_POLL_MS);
  }
  return false;
}

async function quitProcess(zotero: ChildProcess): Promise<void> {
  if (zotero.exitCode !== null || zotero.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => zotero.once("exit", resolve));
  zotero.kill("SIGTERM");
  const stalled = Symbol("stalled");
  const outcome = await Promise.race([
    exited,
    delay(SHUTDOWN_TIMEOUT_MS, stalled),
  ]);
  if (outcome !== stalled) return;
  zotero.kill("SIGKILL");
  await exited;
}

function compact(databasePath: string): PristineZotero {
  using db = new DatabaseSync(databasePath);
  db.exec("pragma wal_checkpoint(truncate)");
  db.exec("pragma journal_mode = delete");
  db.exec("vacuum");

  const integrity = db.prepare("pragma integrity_check").all();
  const first = integrity[0] as { integrity_check?: string } | undefined;
  if (integrity.length !== 1 || first?.integrity_check !== "ok") {
    throw new Error(
      `the harvested database failed integrity_check: ${JSON.stringify(integrity)}.`,
    );
  }
  const violations = db.prepare("pragma foreign_key_check").all();
  if (violations.length > 0) {
    throw new Error(
      `the harvested database failed foreign_key_check: ${JSON.stringify(violations)}.`,
    );
  }

  const { value } = db
    .prepare(
      "select value from settings where setting = 'client' and key = 'lastVersion'",
    )
    .get() as { value: string };
  return { version: value, ...readSchemaVersions(db) };
}
