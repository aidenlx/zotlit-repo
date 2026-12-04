import { Effect, SubscriptionRef } from "effect";

import type { ZoteroDatabase } from "@zotlit/db";
import { loadSqliteWasm } from "@zotlit/drizzle-sqlite-wasm";

import {
  CLOSE,
  closing,
  inserts,
  notes,
  REBUILD,
  stageHead,
  stageWaves,
  WAVES,
} from "./replica-rebuild.ts";

import { REPLICA_FILES } from "#contract/web-worker.ts";
import { wasmReplicaDriver } from "#worker/replica-driver-wasm.ts";
import type { ReplicaDriver } from "#worker/replica-driver.ts";
import { makeReplicaStore } from "#worker/replica-store.ts";
import type { Readable } from "#worker/replica-store.ts";

export interface RebuildStop {
  readonly wasm: Uint8Array<ArrayBuffer>;
  readonly stop: 3 | 5 | 6 | 7;
  readonly phase: "stop" | "restart";
}

const [FILE] = REPLICA_FILES;

const stopHere = (): never => {
  self.postMessage({ stopped: true });
  for (;;);
};

function removeFailing(base: ReplicaDriver, fails: boolean): ReplicaDriver {
  return {
    ...base,
    remove: (file) => {
      if (fails && file === FILE)
        throw new Error("the served file could not be removed");
      base.remove(file);
    },
  };
}

const run = ({ wasm, stop, phase }: RebuildStop) =>
  Effect.gen(function* () {
    const engine = yield* Effect.promise(() =>
      loadSqliteWasm({
        wasm,
        storage: "opfs-sahpool",
        directory: `/rebuild-stop-${stop}`,
      }),
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => engine.close()));
    const base = wasmReplicaDriver(engine);
    const store = yield* makeReplicaStore({
      driver: Effect.succeed(
        removeFailing(base, stop === 7 && phase === "stop"),
      ),
      readable: yield* SubscriptionRef.make<Readable>({
        state: "ready",
        error: null,
      }),
      sliceMillis: 0,
    });
    yield* store.open;
    const read = <A>(f: (db: ZoteroDatabase) => A) =>
      Effect.scoped(Effect.map(store.borrow, (db) => f(db)));
    const files = () => REPLICA_FILES.filter((file) => engine.has(file));
    if (phase === "restart") {
      const served = {
        notes: yield* read(notes),
        integrity: yield* read((db) => db.get("pragma integrity_check")),
        files: files(),
      };
      if (stop >= 6) return served;
      yield* store.rebuild.begin(REBUILD);
      stageHead(store);
      const fetched = stageWaves(store);
      yield* store.rebuild.close(CLOSE);
      return { ...served, fetched, rebuilt: yield* read(notes), after: files() };
    }
    store.stage((db) =>
      db.run(
        "create table storeNotes (id integer primary key, body text not null)",
      ),
    );
    yield* store.apply({ steps: inserts(["old"]), visible: () => true });
    yield* store.rebuild.begin(REBUILD);
    stageHead(store);
    if (stop === 3) {
      stageWaves(store, 1);
      return store.rebuild.stage((db) => {
        db.run(`insert into storeNotes (body) values ('${WAVES[1]}')`);
        return stopHere();
      });
    }
    stageWaves(store);
    if (stop === 5)
      return yield* store.rebuild.close({
        ...CLOSE,
        steps: function* (db) {
          const steps = closing(db);
          yield steps.next().value as never;
          db.run("insert into storeNotes (body) values ('close 1')");
          return stopHere();
        },
      });
    if (stop === 6) {
      yield* store.borrow;
      yield* Effect.forkScoped(store.rebuild.close(CLOSE), {
        startImmediately: true,
      });
      while (!store.report().waitingForReaders) yield* Effect.yieldNow;
    } else yield* store.rebuild.close(CLOSE);
    self.postMessage({ stopped: true });
    return yield* Effect.never;
  }).pipe(Effect.scoped);

self.onmessage = ({ data }: MessageEvent<RebuildStop>) => {
  void Effect.runPromise(run(data)).then(
    (result) => self.postMessage({ result }),
    (error: unknown) => self.postMessage({ error: String(error) }),
  );
};
