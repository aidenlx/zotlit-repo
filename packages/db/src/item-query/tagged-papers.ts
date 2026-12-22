import { Effect } from "effect";

import { readRows } from "./database.ts";
import { taggedPapers } from "./sql/taggedPapers.sql";

export const readTaggedPapers = Effect.fnUntraced(function* ({
  libraryID,
  name,
  budget,
}: {
  readonly libraryID: number;
  readonly name: string;
  readonly budget: number;
}) {
  const rows = yield* readRows(
    "tagged-paper-candidate-set",
    taggedPapers({ name, limit: budget + 1 }),
  );
  if (rows.length > budget) return null;
  return [
    ...new Set(
      rows.flatMap((row) => (row.libraryID === libraryID ? [row.paperID] : [])),
    ),
  ];
});
