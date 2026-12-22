import { readRows } from "./database.ts";

import { libraries } from "#queries/sql/queries.gen.ts";

export const readLibraries = readRows("libraries", libraries());
