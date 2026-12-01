import type { ZoteroDatabase } from "@zotlit/db";
import { recordLocale, stageAccount } from "@zotlit/db/replica";
import type { ApplyStep } from "@zotlit/web-library";

import type { ApplyRequest, ReplicaStore } from "#worker/replica-store.ts";

export const notes = (db: ZoteroDatabase): string[] =>
  db
    .all<{ body: string }>("select body from storeNotes order by id")
    .map((row) => row.body);

export const REBUILD = { locale: "en-GB", userID: 42 } as const;
export const WAVES = ["wave 1", "wave 2", "wave 3"];
const CLOSE_STEPS = 2;
export const REBUILT = [...WAVES, "close 0", "close 1"];

export const stageHead = (store: ReplicaStore) =>
  store.rebuild.stage((db) => {
    db.run(
      "create table if not exists storeNotes (id integer primary key, body text not null)",
    );
    db.run("create table if not exists storeWaves (wave text primary key)");
    stageAccount(db, { userID: REBUILD.userID, username: "reader" });
    recordLocale(db, REBUILD.locale);
  });

export const stageWaves = (store: ReplicaStore, count = WAVES.length) => {
  const held = store.rebuild.stage((db) =>
    db
      .all<{ wave: string }>("select wave from storeWaves")
      .map((row) => row.wave),
  );
  const fetched = WAVES.slice(0, count).filter((wave) => !held.includes(wave));
  for (const wave of fetched)
    store.rebuild.stage((db) => {
      db.run(`insert into storeNotes (body) values ('${wave}')`);
      db.run(`insert into storeWaves (wave) values ('${wave}')`);
    });
  return fetched;
};

export function* closing(db: ZoteroDatabase): Generator<ApplyStep, []> {
  const from = Number(
    db.get<{ value: string }>(
      "select value from replicaSyncMeta where key = 'storeCursor'",
    )?.value ?? 0,
  );
  for (let step = from; step < CLOSE_STEPS; step++) {
    db.run(`insert into storeNotes (body) values ('close ${step}')`);
    db.run(
      `insert or replace into replicaSyncMeta (key, value) values ('storeCursor', ${step + 1})`,
    );
    yield { applied: step + 1, total: CLOSE_STEPS, commit: true };
  }
  db.run("delete from replicaSyncMeta where key = 'storeCursor'");
  return [];
}

export const CLOSE: ApplyRequest = { steps: closing, visible: () => true };

export const rebuildRows = (db: ZoteroDatabase) => ({
  notes: notes(db),
  waves: db.all("select wave from storeWaves order by wave"),
  meta: db.all("select key, value from replicaSyncMeta order by key"),
  account: db.all(
    "select key, value from settings where setting = 'account' and key in ('userID', 'username') order by key",
  ),
  mark: db.get("pragma user_version"),
});

export function inserts(
  bodies: readonly string[],
  first: (db: ZoteroDatabase) => void = () => undefined,
): ApplyRequest["steps"] {
  return function* (db) {
    first(db);
    for (const [index, body] of bodies.entries()) {
      db.run(`insert into storeNotes (body) values ('${body}')`);
      yield { applied: index + 1, total: bodies.length } satisfies ApplyStep;
    }
    return [];
  };
}
