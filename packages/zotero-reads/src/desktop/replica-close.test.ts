import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { ZoteroDatabase } from "@zotlit/db";
import {
  appendInbox,
  closeBuild,
  createReplica,
  deltaSteps,
  drain,
  emptyReport,
  ReplicaWriter,
  SEARCH_RANGE,
  waves,
} from "@zotlit/db/replica";
import { replicaDigest } from "@zotlit/db/replica/invariants";
import { createReplicaSearchTables } from "@zotlit/db/search";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import type { WebApiItem } from "@zotlit/zotero-types/web-api";

import { nodeReplicaDriver } from "./replica-driver-node.ts";

const LIBRARY = hostLibrary();
const root = mkdtempSync(join(tmpdir(), "zotlit-replica-close-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function builtWaves(count: number) {
  const handle = nodeReplicaDriver(mkdtempSync(join(root, "file-")), {
    searchTokenizer: { library: LIBRARY!, version: 1 },
  }).open("replica.sqlite");
  const { db } = handle;
  createReplica(db);
  createReplicaSearchTables(db, 1);
  const writer = new ReplicaWriter(db, "build", {
    now: Temporal.Instant.from("2026-11-30T00:00:00Z"),
  });
  const items = Array.from({ length: count }, (_, n): WebApiItem => {
    const key = `RANGE${String(n).padStart(3, "0")}`;
    return {
      key,
      version: 1,
      library: { type: "user", id: 7, name: "user" },
      data: { key, version: 1, itemType: "book", title: `Ranged book ${n}` },
    } as unknown as WebApiItem;
  });
  const report = emptyReport();
  for (const wave of waves(items))
    drain(writer.wave(db, { libraryID: 1, items: wave }, { report }));
  return { db, items, close: () => handle.close() };
}

const searchRows = (db: ZoteroDatabase) => ({
  items: db.all(
    "select itemID, key, activity from itemIndexItems order by itemID",
  ),
  index: db.all("select rowid, title from itemIndex order by rowid"),
});

describe.skipIf(LIBRARY === null)("the close of a first sync", () => {
  it("resumes a close stopped inside the search ranges at the first range that is not written, and writes each row once", () => {
    const count = SEARCH_RANGE + 300;
    const whole = builtWaves(count);
    drain(closeBuild(whole.db));
    const stopped = builtWaves(count);
    const close = closeBuild(stopped.db, function* () {
      yield;
      throw new Error("the close passed the stop");
    });
    const writes: string[] = [];
    for (let commits = 0; commits < 3;)
      if (close.next().value === true) commits++;
    close.return(undefined);
    writes.push(
      ...stopped.db
        .all<{ name: string }>(
          "select name from sqlite_schema where name like 'replicaBuild%' order by name",
        )
        .map((row) => row.name),
    );
    expect(writes).toEqual(["replicaBuildSearch"]);
    expect(stopped.db.get("select count(*) as n from itemIndexItems")).toEqual({
      n: SEARCH_RANGE,
    });
    let finished = false;
    drain(
      closeBuild(stopped.db, function* () {
        yield;
        finished = true;
      }),
    );
    expect(finished).toBe(true);
    expect(searchRows(stopped.db)).toEqual(searchRows(whole.db));
    expect(stopped.db.get("select count(*) as n from itemIndexItems")).toEqual({
      n: count,
    });
    whole.close();
    stopped.close();
  });
});

describe.skipIf(LIBRARY === null)(
  "a later sync that the caller rolls back",
  () => {
    it("leaves every table and the search index as they were after a stop at each step", () => {
      const built = builtWaves(40);
      drain(closeBuild(built.db));
      const { db, items } = built;
      const library = { type: "user", id: 7 } as const;
      const changed = items.slice(0, 30).map((item): WebApiItem => ({
        ...item,
        version: 2,
        data: {
          ...item.data,
          version: 2,
          title: `${String(item.data.title)} again`,
        },
      }));
      const deleted = items.slice(30, 35).map((item) => item.key);
      const steps = () => {
        appendInbox(db, library, { list: "items", values: changed });
        appendInbox(db, library, { list: "deletedItems", values: deleted });
        return deltaSteps(
          db,
          {
            removed: [],
            libraries: [
              {
                library,
                targetVersion: 2,
                notesAccess: true,
                records: changed.length + deleted.length,
              },
            ],
          },
          { now: Temporal.Instant.from("2026-11-30T01:00:00Z") },
        );
      };
      const before = replicaDigest(db);
      db.run("begin immediate");
      const total = [...steps()].length;
      db.run("rollback");
      expect(total).toBeGreaterThan(20);
      for (let stop = 1; stop <= total; stop++) {
        db.run("begin immediate");
        const run = steps();
        for (let step = 0; step < stop; step++) run.next();
        run.return([]);
        db.run("rollback");
        expect(replicaDigest(db), `a stop after step ${stop}`).toEqual(before);
      }
      db.transaction(() => drain(steps()));
      const after = replicaDigest(db);
      expect(after["itemIndex"]).not.toBe(before["itemIndex"]);
      expect(after["itemIndexItems"]).not.toBe(before["itemIndexItems"]);
      built.close();
    });
  },
);
