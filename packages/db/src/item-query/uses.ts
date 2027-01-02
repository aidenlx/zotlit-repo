import type { Uses } from "#queries/uses.ts";
import { Effect } from "effect";

import type { ItemQueryDatabase, ItemQueryReaderError } from "./database.ts";
import { readRows } from "./database.ts";

import { usePapersOf, usesByPaper } from "#queries/uses.ts";

export const readUsesByPaper = (
  uses: Uses,
): Effect.Effect<Uses, ItemQueryReaderError, ItemQueryDatabase> =>
  Effect.map(readRows("use-papers", usePapersOf(uses)), (rows) =>
    usesByPaper(uses, rows),
  );
