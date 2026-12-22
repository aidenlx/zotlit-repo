import { readRows } from "./database.ts";

import { libraries } from "#queries/sql/libraries.sql";

export const readLibraries = readRows("libraries", libraries());
