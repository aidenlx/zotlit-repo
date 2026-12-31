import { copyFile, cp } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { DEFAULT_ZOTERO_VERSION } from "./paired-zotero.ts";

export const PRISTINE_SCHEMA_VERSIONS = {
  userdata: 133,
  compatibility: 9,
} as const;

const PRISTINE_ZOTERO = dirname(
  createRequire(import.meta.url).resolve(
    "@zotlit/pristine-zotero/package.json",
  ),
);

export function writePristineDatabase(databasePath: string): Promise<void> {
  return copyFile(join(PRISTINE_ZOTERO, "zotero.sqlite"), databasePath);
}

export function writePristineStyles(dataDir: string): Promise<void> {
  return cp(join(PRISTINE_ZOTERO, "styles"), join(dataDir, "styles"), {
    recursive: true,
  });
}

/**
 * Better BibTeX waits for Zotero to install all its bundled files while
 * `translatorCache` does not hold the translators of Better BibTeX.
 */
export async function writeFirstStart(dataDir: string): Promise<void> {
  const firstStart = process.env.ZOTERO_FIRST_START;
  if (!firstStart) return;
  // Zotero reads each translator again whose time is not the one in translatorCache.
  await cp(join(firstStart, "translators"), join(dataDir, "translators"), {
    recursive: true,
    preserveTimestamps: true,
  });
  using db = new DatabaseSync(join(dataDir, "zotero.sqlite"));
  db.prepare("attach ? as firstStart").run(
    join(firstStart, "first-start.sqlite"),
  );
  db.exec(`begin;
    delete from main.translatorCache;
    insert into main.translatorCache select * from firstStart.translatorCache;
    replace into main.version select * from firstStart.version;
    commit;`);
}

export interface SchemaVersions {
  userdata: number;
  compatibility: number;
}

export function readSchemaVersions(db: DatabaseSync): SchemaVersions {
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
