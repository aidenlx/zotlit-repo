import { sql } from "@zotlit/sqlite";

/**
 * Both numbers stay the same until the rows can differ: `version` changes with
 * a commit of another connection, and `changes` with a write of this one.
 */
export const DATABASE_STATE = sql<{
  version: number;
  changes: number;
}>`select (select data_version from pragma_data_version) as version, total_changes() as changes`;
