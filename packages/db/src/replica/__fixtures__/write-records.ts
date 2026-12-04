import type { ZoteroDatabase } from "#client/database.ts";

import type { ReplicaRecords } from "#replica/normalize.ts";
import { waves } from "#replica/wave.ts";
import type { WaveReport, WriterOptions } from "#replica/writer.ts";
import { drain, emptyReport, ReplicaWriter } from "#replica/writer.ts";

export interface ReplicaChanges extends ReplicaRecords {
  readonly libraryID: number;
  readonly deleted?: {
    readonly collections?: readonly string[];
    readonly items?: readonly string[];
  };
}

export function writeRecords(
  db: ZoteroDatabase,
  changes: ReplicaChanges,
  options?: WriterOptions,
): WaveReport {
  const writer = new ReplicaWriter(db, "delta", options);
  const report = emptyReport();
  const { libraryID } = changes;
  for (const collections of waves(changes.collections ?? []))
    drain(writer.wave(db, { libraryID, collections }, { report }));
  for (const items of waves(changes.items ?? []))
    drain(writer.wave(db, { libraryID, items }, { report }));
  drain(
    writer.remove(
      db,
      { libraryID, items: changes.deleted?.items ?? [] },
      { report },
    ),
  );
  drain(
    writer.remove(
      db,
      { libraryID, collections: changes.deleted?.collections ?? [] },
      { report },
    ),
  );
  drain(writer.closePass(db, libraryID, { report }));
  drain(writer.finish(db));
  return report;
}
