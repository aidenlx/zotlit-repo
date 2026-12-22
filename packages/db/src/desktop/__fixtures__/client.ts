import type { NodeDatabaseClient } from "#desktop/node-client.ts";
import type { DatabaseSyncOptions } from "node:sqlite";
import { DatabaseSync } from "node:sqlite";

import { connectClient } from "#desktop/node-client.ts";

export function createClient(
  path: string,
  options: DatabaseSyncOptions = {},
): NodeDatabaseClient {
  return connectClient(new DatabaseSync(path, options));
}
