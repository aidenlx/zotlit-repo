import type { NodeDatabaseClient } from "#desktop/node-client.ts";
import { Effect } from "effect";
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { sqlStatement } from "@zotlit/config/sql-module";
import type { ScenarioDatabase } from "@zotlit/db-testing/scenario";
import type { Sql } from "@zotlit/sqlite";

import type {
  AnnotationCandidateLeaf,
  AttachmentCandidateLeaf,
  SeekCandidateLeaf,
} from "#item-query/index.ts";
import {
  ItemQueryDatabase,
  ItemQueryStatementObserver,
  readAnnotationCandidateSet,
  readAttachmentCandidateSet,
  readCandidateSet,
  readParentCandidateSet,
} from "#item-query/index.ts";

import { libraries } from "#queries/sql/libraries.sql";
import { localReadOnlyLibraries } from "#queries/sql/localReadOnlyLibraries.sql";

const ITEM_LEAVES: Record<SeekCandidateLeaf["kind"], SeekCandidateLeaf> = {
  tag: { kind: "tag", value: "to-read" },
  key: { kind: "key", key: "ART2FULL" },
  keys: { kind: "keys", keys: ["ART2FULL"] },
  field: { kind: "field", fieldIDs: [1], value: "12" },
  collection: { kind: "collection", collectionIDs: [1] },
};
const ATTACHMENT_LEAVES: Record<
  AttachmentCandidateLeaf["kind"],
  AttachmentCandidateLeaf
> = {
  tag: { kind: "tag", value: "to-read" },
  key: { kind: "key", value: "PDF2LIVE" },
  keys: { kind: "keys", keys: ["PDF2LIVE"] },
  contentType: { kind: "contentType", value: "application/pdf" },
  linkMode: { kind: "linkMode", value: "linked_url" },
  fileType: { kind: "fileType", value: "pdf" },
};
const ANNOTATION_LEAVES: Record<
  AnnotationCandidateLeaf["kind"],
  AnnotationCandidateLeaf
> = {
  tag: { kind: "tag", value: "to-read" },
  keys: { kind: "keys", keys: ["ANN2HGHT"] },
  type: { kind: "type", value: "highlight" },
  color: { kind: "color", value: "yellow" },
};

const candidateReads = Effect.gen(function* () {
  // The limit 0 makes a tag take the statement for a common tag too.
  const scope = { libraryID: 1, limit: 0 };
  for (const leaf of Object.values(ITEM_LEAVES)) {
    yield* readCandidateSet({ ...scope, leaf });
    yield* readParentCandidateSet({
      ...scope,
      relation: "attachment-item",
      leaf,
      budget: 0,
    });
  }
  for (const leaf of Object.values(ATTACHMENT_LEAVES))
    yield* readAttachmentCandidateSet({ ...scope, leaf });
  for (const leaf of Object.values(ANNOTATION_LEAVES))
    yield* readAnnotationCandidateSet({ ...scope, leaf });
});

export function readerStatementTexts({
  db,
}: ScenarioDatabase<NodeDatabaseClient>): string[] {
  const written: Sql[] = [];
  Effect.runSync(
    candidateReads.pipe(
      Effect.provideService(ItemQueryStatementObserver, (run) => {
        if (run.reader !== "layout") written.push(run.statement);
      }),
      Effect.provideService(ItemQueryDatabase, { client: db }),
    ),
  );
  const fixed = globSync(join(import.meta.dirname, "../sql/*.sql")).map(
    (file) => sqlStatement(readFileSync(file, "utf8")),
  );
  return [
    ...new Set(
      [libraries(), localReadOnlyLibraries(), ...fixed, ...written].map(
        ({ text }) => text,
      ),
    ),
  ].filter((text) => !text.includes("itemIndexItems"));
}
