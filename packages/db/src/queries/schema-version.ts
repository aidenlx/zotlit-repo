// Reports the Zotero schema versions of the database being read.
import type { ZoteroDatabase } from "#client/database.ts";

import { readDatabaseLayout } from "#layout/index.ts";

/**
 * Inclusive version ranges ZotLit is tested against, keyed by the
 * `version.schema` row that holds each one. This is the range of Zotero clients
 * exercised. The typed schema exposes newer columns. A query selects one of
 * them only when `readDatabaseLayout(db).has(table, column)` says the copy
 * has it, so it also reads supported userdata 125 databases.
 *
 * - `userdata` counts Zotero's applied migration steps. Zotero 9.0.0 through
 *   9.0.6 sit at 125; Zotero 10.0.0 raises it to 129, 10.0.5 to 130, 10.0.8
 *   to 131, and 11.0 to 133.
 * - `compatibility` is the client generation the file demands. Zotero refuses a
 *   database whose value exceeds its own `_maxCompatibility` — 7 on Zotero 9,
 *   9 on Zotero 10 and 11.
 *
 * @see https://github.com/zotero/zotero/blob/10.0.0/resource/schema/userdata.sql
 * @see https://github.com/zotero/zotero/blob/10.0.0/chrome/content/zotero/xpcom/schema.js#L45
 */
export const SUPPORTED_SCHEMA_VERSIONS = {
  userdata: { min: 125, max: 133 },
  compatibility: { min: 7, max: 9 },
} as const;

export interface ZoteroSchemaVersions {
  /** `null` when the database carries no `userdata` row. */
  userdata: number | null;
  /** `null` when the database carries no `compatibility` row. */
  compatibility: number | null;
  /** Both versions are present and inside {@link SUPPORTED_SCHEMA_VERSIONS}. */
  supported: boolean;
}

/**
 * `supported: false` means ZotLit reads a database shape it was never tested
 * against, so a query may return wrong data or none. The caller decides what to
 * do with that; the read itself stays allowed, because a stale range would
 * otherwise block a working Zotero upgrade.
 *
 * The stamps come from the layout of the copy (`readDatabaseLayout`), which
 * reads them once for each copy.
 */
export function getSchemaVersions(db: ZoteroDatabase): ZoteroSchemaVersions {
  const { userdata, compatibility } = readDatabaseLayout(db).versions;
  const supported =
    inRange(userdata, SUPPORTED_SCHEMA_VERSIONS.userdata) &&
    inRange(compatibility, SUPPORTED_SCHEMA_VERSIONS.compatibility);
  return { userdata, compatibility, supported };
}

function inRange(
  version: number | null,
  { min, max }: { min: number; max: number },
): boolean {
  return version !== null && version >= min && version <= max;
}
