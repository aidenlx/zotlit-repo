import { describe, expect, it } from "vitest";

import { openNodeReplica } from "./__fixtures__/parity.ts";
import type { RemoteLibrary } from "./sync-store.ts";
import {
  appendVersionPage,
  clearVersionManifest,
  resetVersionManifest,
} from "./version-manifest.ts";

function recordedReplica() {
  const replica = openNodeReplica();
  const ran: string[] = [];
  const prepare = replica.sqlite.prepare.bind(replica.sqlite);
  replica.sqlite.prepare = (source: string) => {
    const statement = prepare(source);
    for (const method of ["all", "get", "run", "iterate"] as const) {
      const call = statement[method].bind(statement) as (
        ...args: unknown[]
      ) => never;
      statement[method] = ((...args: unknown[]) => {
        ran.push(source);
        return call(...args);
      }) as never;
    }
    return statement;
  };
  return { ...replica, ran };
}

const listed = (
  db: ReturnType<typeof openNodeReplica>["db"],
  library: RemoteLibrary,
) => {
  resetVersionManifest(db, library, { objectType: "item", rank: 0 });
  appendVersionPage(db, library, {
    objectType: "item",
    rank: 0,
    page: { [`KEY${library.type}${library.id}`]: 1 },
  });
};

const manifest = (replica: ReturnType<typeof openNodeReplica>) =>
  replica.sqlite
    .prepare(
      "select name from sqlite_temp_schema where name = 'replicaVersionManifest'",
    )
    .get() === undefined
    ? null
    : replica.sqlite
        .prepare(
          "select libraryType, remoteID from temp.replicaVersionManifest order by libraryType, remoteID",
        )
        .all();

describe("the version manifest", () => {
  it("keeps the rows of the other libraries when one library is cleared, and drops the table without a delete when it holds only that library", () => {
    const replica = recordedReplica();
    const libraries: RemoteLibrary[] = [
      { type: "group", id: 5 },
      { type: "group", id: 9 },
      { type: "user", id: 7 },
    ];
    for (const library of libraries) listed(replica.db, library);
    clearVersionManifest(replica.db, libraries[1]!);
    expect(manifest(replica)).toEqual([
      { libraryType: "group", remoteID: 5 },
      { libraryType: "user", remoteID: 7 },
    ]);
    clearVersionManifest(replica.db, libraries[2]!);
    expect(manifest(replica)).toEqual([{ libraryType: "group", remoteID: 5 }]);
    replica.ran.length = 0;
    clearVersionManifest(replica.db, libraries[0]!);
    expect(manifest(replica)).toBeNull();
    expect(
      replica.ran.filter((source) =>
        source.includes("delete from temp.replicaVersionManifest"),
      ),
    ).toEqual([]);
    replica.close();
  });
});
