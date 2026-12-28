import type { ChildProcess } from "node:child_process";
import {
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { gunzipSync, gzipSync } from "node:zlib";

import {
  DEFAULT_ZOTERO_VERSION,
  QUIET_FIRST_RUN_PREFS,
  resolveZoteroApp,
  spawnZotero,
} from "./paired-zotero.ts";

import { isErrnoException } from "#errno";

export const PRISTINE_SCHEMA_VERSIONS = {
  userdata: 133,
  compatibility: 9,
} as const;

export const PRISTINE_TEMPLATE_PATH = join(
  import.meta.dirname,
  "pristine-zotero.sqlite.gz",
);

export async function writePristineDatabase(
  databasePath: string,
): Promise<void> {
  const compressed = await readFile(PRISTINE_TEMPLATE_PATH).catch(() => {
    throw new Error(
      `no pristine template at ${PRISTINE_TEMPLATE_PATH}.` +
        ` Harvest one with 'pnpm fixture harvest'.`,
    );
  });
  await writeFile(databasePath, gunzipSync(compressed));
}

export const PRISTINE_STYLES_PATH = join(
  import.meta.dirname,
  "pristine-styles.json.gz",
);

const STYLES_DIR = "styles";
const HIDDEN_DIR = "hidden";
const CSL_EXT = ".csl";

export async function writePristineStyles(dataDir: string): Promise<void> {
  const compressed = await readFile(PRISTINE_STYLES_PATH).catch(() => {
    throw new Error(
      `no pristine styles at ${PRISTINE_STYLES_PATH}.` +
        ` Harvest them with 'pnpm fixture harvest'.`,
    );
  });
  const styles = readStyleArchive(compressed);
  for (const [name, xml] of Object.entries(styles)) {
    const path = join(dataDir, STYLES_DIR, ...name.split("/"));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, xml);
  }
}

function readStyleArchive(compressed: Buffer): Record<string, string> {
  return JSON.parse(gunzipSync(compressed).toString("utf8")) as Record<
    string,
    string
  >;
}

export interface SchemaVersions {
  userdata: number;
  compatibility: number;
}

function readSchemaVersions(db: DatabaseSync): SchemaVersions {
  const rows = db
    .prepare("select schema, version from version where schema in (?, ?)")
    .all("userdata", "compatibility") as { schema: string; version: number }[];
  const read = (schema: string): number => {
    const row = rows.find((candidate) => candidate.schema === schema);
    if (!row) throw new Error(`the database declares no ${schema} version.`);
    return row.version;
  };
  return { userdata: read("userdata"), compatibility: read("compatibility") };
}

export function assertSchemaVersions(db: DatabaseSync): SchemaVersions {
  const found = readSchemaVersions(db);
  const expected = PRISTINE_SCHEMA_VERSIONS;
  if (
    found.userdata === expected.userdata &&
    found.compatibility === expected.compatibility
  ) {
    return found;
  }
  throw new Error(
    `the pristine template declares userdata ${found.userdata} / compatibility ${found.compatibility},` +
      ` and the Fixture targets userdata ${expected.userdata} / compatibility ${expected.compatibility}.` +
      ` Harvest a template from Zotero ${DEFAULT_ZOTERO_VERSION}, or move the target to the new schema era.`,
  );
}

export interface HarvestReport {
  applicationDir: string;
  userdata: number;
  compatibility: number;
  bytes: number;
  compressedBytes: number;
  styles: number;
  stylesCompressedBytes: number;
}

const INIT_TIMEOUT_MS = 300_000;
const POLL_INTERVAL_MS = 1_000;
const QUIET_POLLS = 8;
const SHUTDOWN_TIMEOUT_MS = 30_000;
const SHUTDOWN_POLL_MS = 100;

export async function harvestPristineTemplate(
  workDir: string,
): Promise<HarvestReport> {
  const target = {
    profileDir: join(workDir, "profile"),
    dataDir: join(workDir, "data"),
  };
  const databasePath = join(target.dataDir, "zotero.sqlite");

  await rm(workDir, { recursive: true, force: true });
  await mkdir(target.profileDir, { recursive: true });
  await mkdir(target.dataDir, { recursive: true });
  await writeFile(
    join(target.profileDir, "prefs.js"),
    [...QUIET_FIRST_RUN_PREFS, ""].join("\n"),
  );

  const applicationDir = await resolveZoteroApp();
  console.log(`First-running ${applicationDir} on an empty data directory`);
  const zotero = spawnZotero(applicationDir, target, { detached: true });
  try {
    await waitForInitialization(zotero, target.dataDir);
    console.log("Zotero settled; quitting it");
  } finally {
    await quitZotero(zotero);
  }

  const report = compact(databasePath, applicationDir);
  const template = gzipSync(await readFile(databasePath), { level: 9 });
  await writeFile(PRISTINE_TEMPLATE_PATH, template);

  const styles = await captureStyles(target.dataDir);
  const archive = gzipSync(JSON.stringify(styles), { level: 9 });
  await writeFile(PRISTINE_STYLES_PATH, archive);

  await rm(workDir, { recursive: true, force: true });
  return {
    ...report,
    compressedBytes: template.byteLength,
    styles: Object.keys(styles).length,
    stylesCompressedBytes: archive.byteLength,
  };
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

async function captureStyles(dataDir: string): Promise<Record<string, string>> {
  const root = join(dataDir, STYLES_DIR);
  const styles: Record<string, string> = {};
  for (const prefix of ["", HIDDEN_DIR]) {
    const dir = join(root, prefix);
    const names = await readdir(dir).catch(() => []);
    for (const name of names.filter((entry) => entry.endsWith(CSL_EXT))) {
      styles[prefix ? `${prefix}/${name}` : name] = await readFile(
        join(dir, name),
        "utf8",
      );
    }
  }
  if (Object.keys(styles).length === 0) {
    throw new Error(`the first run unpacked no CSL style into ${root}.`);
  }
  return styles;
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

function compact(
  databasePath: string,
  applicationDir: string,
): Pick<
  HarvestReport,
  "applicationDir" | "userdata" | "compatibility" | "bytes"
> {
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

  const versions = assertSchemaVersions(db);
  const pageSize = db.prepare("pragma page_size").get() as {
    page_size: number;
  };
  const pageCount = db.prepare("pragma page_count").get() as {
    page_count: number;
  };
  return {
    applicationDir,
    ...versions,
    bytes: pageSize.page_size * pageCount.page_count,
  };
}
