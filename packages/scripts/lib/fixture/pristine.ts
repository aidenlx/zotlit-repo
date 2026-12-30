import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";

import { DEFAULT_ZOTERO_VERSION } from "./paired-zotero.ts";

export const PRISTINE_SCHEMA_VERSIONS = {
  userdata: 133,
  compatibility: 9,
} as const;

const PRISTINE_TEMPLATE_PATH = join(
  import.meta.dirname,
  "pristine-zotero.sqlite.gz",
);

export async function writePristineDatabase(
  databasePath: string,
): Promise<void> {
  const compressed = await readFile(PRISTINE_TEMPLATE_PATH).catch(() => {
    throw new Error(`no pristine template at ${PRISTINE_TEMPLATE_PATH}.`);
  });
  await writeFile(databasePath, gunzipSync(compressed));
}

const PRISTINE_STYLES_PATH = join(
  import.meta.dirname,
  "pristine-styles.json.gz",
);

const STYLES_DIR = "styles";

export async function writePristineStyles(dataDir: string): Promise<void> {
  const compressed = await readFile(PRISTINE_STYLES_PATH).catch(() => {
    throw new Error(`no pristine styles at ${PRISTINE_STYLES_PATH}.`);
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
