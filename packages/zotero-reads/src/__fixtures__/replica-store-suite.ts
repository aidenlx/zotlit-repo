import { it } from "@effect/vitest";
import { Cause, DateTime, Deferred, Effect, Exit, Fiber, Scope, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, expectTypeOf } from "vitest";

import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import type { ZoteroDatabase, ZoteroWriteDatabase } from "@zotlit/db";
import { beginLibraryPass, recordUnchanged } from "@zotlit/db/replica";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";
import {
  CLOSE,
  inserts,
  notes,
  REBUILD,
  REBUILT,
  rebuildRows,
  stageHead,
  stageWaves,
  WAVES,
} from "#__fixtures__/replica-rebuild.ts";
import type { DbUnavailable } from "#contract/rpc.ts";
import { REPLICA_FILES } from "#contract/web-worker.ts";
import type { ReplicaDriver, ReplicaHandle } from "#worker/replica-driver.ts";
import { makeReplicaStore } from "#worker/replica-store.ts";
import type {
  Readable,
  ReplicaStore,
  ReplicaStoreOptions,
} from "#worker/replica-store.ts";

export interface ReplicaPlace {
  readonly driver: () => Promise<ReplicaDriver>;
  readonly exists: (file: string) => boolean;
  readonly leaveSidecars: (file: string) => void;
  readonly stopsInside: (file: string, write: string) => Promise<ReplicaPlace>;
}

export interface ReplicaStoreSuite {
  readonly place: () => Promise<ReplicaPlace>;
  readonly applyMaintenanceStatements: number;
  readonly driverCasesOnly?: boolean;
}

const [FILE, BUILD_FILE] = REPLICA_FILES;

const HOLD_BACK = "20 millis";
const MARKER = "marker-of-the-open-apply";

interface Faults {
  failing: boolean;
  checkpointFails?: boolean;
  renewFails?: boolean;
  closeFails?: boolean;
  refusing?: boolean;
  stageRollbackFails?: boolean;
  removeFails?: string;
  onOpen?: () => void;
  opens: number;
  closes?: number;
}

function withFailingRollback(
  db: ZoteroWriteDatabase,
  faults: Faults,
): ZoteroWriteDatabase {
  return new Proxy(db, {
    get(target, key) {
      if (key === "transaction" && faults.stageRollbackFails)
        return (write: (tx: ZoteroWriteDatabase) => unknown) => {
          target.run("begin");
          const written = write(target);
          target.run("commit");
          return written;
        };
      const value: unknown = Reflect.get(target, key, target);
      const bound: unknown =
        typeof value === "function" ? value.bind(target) : value;
      return bound;
    },
  });
}

function faulty(driver: ReplicaDriver, faults: Faults): ReplicaDriver {
  return {
    ...driver,
    remove: (file) => {
      if (faults.removeFails === file)
        throw new Error("the replica file could not be removed");
      driver.remove(file);
    },
    open: (file) => {
      faults.opens++;
      if (faults.refusing) throw new Error("the replica file is held");
      const handle = driver.open(file);
      faults.onOpen?.();
      let seen: ZoteroWriteDatabase | undefined;
      let proxy: ZoteroWriteDatabase | undefined;
      return {
        get db() {
          if (seen !== handle.db) {
            seen = handle.db;
            proxy = withFailingRollback(handle.db, faults);
          }
          return proxy!;
        },
        statements: () => handle.statements(),
        changes: () => handle.changes(),
        inTransaction: () => handle.inTransaction(),
        exec: (text) => handle.exec(text),
        run: (text) => {
          if (faults.failing && text === "rollback")
            throw new Error(`disk I/O error at ${text}`);
          handle.run(text);
        },
        commitApply: () => {
          if (faults.failing) throw new Error("disk I/O error at commit");
          handle.commitApply();
        },
        checkpoint: () => {
          if (faults.checkpointFails)
            throw new Error("disk I/O error at the checkpoint");
          handle.checkpoint();
        },
        renew: () => {
          if (faults.renewFails)
            throw new Error("disk I/O error at the renewal");
          return handle.renew();
        },
        releaseStatements: () => handle.releaseStatements(),
        close: () => {
          faults.closes = (faults.closes ?? 0) + 1;
          handle.close();
          if (faults.closeFails) throw new Error("disk I/O error at the close");
        },
      } satisfies ReplicaHandle;
    },
  };
}

export function describeReplicaStore(
  name: string,
  suite: ReplicaStoreSuite,
): void {
  const completeFile = (place: ReplicaPlace) =>
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* makeReplicaStore({
          driver: Effect.promise(() => place.driver()),
          readable: yield* SubscriptionRef.make<Readable>({
            state: "ready",
            error: null,
          }),
        });
        yield* store.open;
        if (store.report().committed.complete) return;
        store.stage((db) =>
          db.run(
            "create table storeNotes (id integer primary key, body text not null)",
          ),
        );
        yield* store.apply({ steps: inserts([]), visible: () => false });
      }),
    ).pipe(cannotFail("The suite prepares its replica on a healthy driver"));

  const openStore = (
    options: Partial<ReplicaStoreOptions> & {
      readonly base?: ReplicaDriver;
      readonly faults?: Faults;
      readonly opened?: boolean;
      readonly place?: ReplicaPlace;
    } = {},
  ) =>
    Effect.gen(function* () {
      const { base, faults, opened = true, ...rest } = options;
      const place =
        options.place ?? (yield* Effect.promise(() => suite.place()));
      const driver = base ?? (yield* Effect.promise(() => place.driver()));
      if (opened) yield* completeFile(place);
      const store = yield* makeReplicaStore({
        driver: Effect.succeed(faults ? faulty(driver, faults) : driver),
        readable: yield* SubscriptionRef.make<Readable>({
          state: "ready",
          error: null,
        }),
        holdBack: HOLD_BACK,
        sliceMillis: 0,
        ...rest,
      });
      if (opened) {
        yield* store.open;
        store.stage((db) =>
          db.run(
            "create table if not exists storeNotes (id integer primary key, body text not null)",
          ),
        );
      }
      const read = <A>(f: (db: ZoteroDatabase) => A) =>
        Effect.scoped(Effect.map(store.borrow, (db) => f(db)));
      return { store, driver, place, file: FILE, read };
    });

  const closedReplica = <E>(
    prepare: (store: ReplicaStore) => Effect.Effect<void, E>,
  ) =>
    Effect.gen(function* () {
      const place = yield* Effect.promise(() => suite.place());
      yield* Effect.scoped(
        Effect.gen(function* () {
          const { store } = yield* openStore({ place });
          yield* prepare(store).pipe(
            cannotFail("The test prepares the closed replica on a healthy driver"),
          );
        }),
      );
      return place;
    });

  describe(`the Replica Store on ${name}`, () => {
    if (!suite.driverCasesOnly) {
      it.effect("retains only untouched revisions on group-only publication and invalidates all on a personal change", () =>
        Effect.gen(function* () {
          const { store, read } = yield* openStore();
          store.stage((db) => {
            db.run("insert into libraries (libraryID, type, editable, filesEditable) values (20, 'group', 0, 0), (21, 'group', 0, 0)");
            db.run("insert into groups (groupID, libraryID, name, description, version) values (7, 20, 'A', '', 1), (8, 21, 'B', '', 1)");
          });
          const tokens = () => read((db) => [1, 20, 21].map(id => store.libraryRevision(db, id)));
          const publish = (library: {type: "user" | "group"; id: number}) => store.apply({
            incremental: true,
            steps: function* (db) {
              db.run("insert into storeNotes (body) values ('changed')");
              yield { applied: 1, total: 1 };
              return [{library, outcome: "applied", version: 2, applied: 1, removed: 0, changed: true, pending: [], skipped: []}];
            },
            visible: () => true,
          });
          const before = yield* tokens();
          yield* publish({type: "group", id: 7});
          const group = yield* tokens();
          expect(group[0]).toBe(before[0]);
          expect(group[1]).not.toBe(before[1]);
          expect(group[2]).toBe(before[2]);
          yield* publish({type: "user", id: 42});
          const personal = yield* tokens();
          for (const [index, token] of personal.entries()) expect(token).not.toBe(group[index]);
        }),
      );

      it.effect(
        "keeps a reader that comes between the slices of an apply waiting, then gives it the complete new state",
        () =>
          Effect.gen(function* () {
            let slices = 0;
            let reader: Fiber.Fiber<string[], DbUnavailable> | undefined;
            const pending: boolean[] = [];
            let probe: Effect.Effect<void> = Effect.void;
            const { store, read } = yield* openStore({
              betweenSlices: Effect.suspend(() => probe),
            });
            yield* store.apply({ steps: inserts(["old"]), visible: () => true });
            probe = Effect.gen(function* () {
              if (++slices === 1)
                reader = yield* Effect.forkDetach(read(notes), {
                  startImmediately: true,
                });
              else pending.push(reader!.pollUnsafe() === undefined);
            });
            yield* store.apply({
              steps: inserts(["a", "b", "c"]),
              visible: () => true,
            });
            expect(pending.length).toBeGreaterThan(0);
            expect(pending.every(Boolean)).toBe(true);
            const readerResult = yield* Fiber.join(reader!);
            expect(readerResult).toEqual(["old", "a", "b", "c"]);
          }).pipe(Effect.scoped),
      );

      it.effect("pauses after the last step of an apply, before its commit", () =>
        Effect.gen(function* () {
          let ended = false;
          const atPauses: boolean[] = [];
          const { store, read } = yield* openStore({
            betweenSlices: Effect.sync(() => {
              atPauses.push(ended);
            }),
          });
          yield* store.apply({
            steps: function* (db) {
              db.run("insert into storeNotes (body) values ('step')");
              yield { applied: 1, total: 1 };
              db.run("insert into storeNotes (body) values ('end')");
              ended = true;
              return [];
            },
            visible: () => true,
          });
          const applied = yield* read(notes);
          expect(atPauses.at(-1)).toBe(true);
          expect(applied).toEqual(["step", "end"]);
        }).pipe(Effect.scoped),
      );

      it.effect(
        "revokes a yielding borrow after the hold-back and begins the apply once it is released, with new borrows held back",
        () =>
          Effect.gen(function* () {
            const { store, read } = yield* openStore();
            const pin = yield* Scope.make();
            const { revoked } = yield* Scope.provide(store.borrowYielding, pin);
            const notice = yield* Effect.forkChild(revoked, {
              startImmediately: true,
            });
            let began = false;
            const applying = yield* Effect.forkChild(
              store.apply({
                steps: (db) => {
                  began = true;
                  return inserts(["late"])(db);
                },
                visible: () => true,
              }),
              { startImmediately: true },
            );
            yield* TestClock.adjust("19 millis");
            expect(notice.pollUnsafe()).toBeUndefined();
            yield* TestClock.adjust("1 millis");
            yield* Fiber.join(notice);
            const held = yield* Effect.forkChild(read(notes), {
              startImmediately: true,
            });
            expect(began).toBe(false);
            expect(held.pollUnsafe()).toBeUndefined();
            yield* Scope.close(pin, Exit.void);
            yield* Fiber.join(applying);
            expect(began).toBe(true);
            const heldResult = yield* Fiber.join(held);
            expect(heldResult).toEqual(["late"]);
          }).pipe(Effect.scoped),
      );

      it.effect(
        "begins an apply only when no borrow is held, and holds new borrows back while it waits",
        () =>
          Effect.gen(function* () {
            const { store, read } = yield* openStore();
            const pin = yield* Scope.make();
            const pinned = yield* Scope.provide(store.borrow, pin);
            let began = false;
            const applying = yield* Effect.forkChild(
              store.apply({
                steps: (db) => {
                  began = true;
                  return inserts(["late"])(db);
                },
                visible: () => true,
              }),
              { startImmediately: true },
            );
            expect(store.report().waitingForReaders).toBe(true);
            const held = yield* Effect.forkChild(read(notes), {
              startImmediately: true,
            });
            expect(held.pollUnsafe()).toBeUndefined();
            yield* TestClock.adjust("1 second");
            expect(began).toBe(false);
            expect(notes(pinned)).toEqual([]);
            yield* Scope.close(pin, Exit.void);
            yield* Fiber.join(applying);
            expect(began).toBe(true);
            const appliedNotes = yield* read(notes);
            expect(appliedNotes).toEqual(["late"]);
            yield* Fiber.join(held);
          }).pipe(Effect.scoped),
      );

      it.effect(
        "leaves the complete old state when the apply stops between slices",
        () =>
          Effect.gen(function* () {
            const second = yield* Deferred.make<void>();
            let slices = -1;
            const { store, read } = yield* openStore({
              betweenSlices: Effect.suspend(() =>
                slices >= 0 && ++slices === 2
                  ? Effect.andThen(Deferred.succeed(second, undefined), Effect.never)
                  : Effect.void,
              ),
            });
            yield* store.apply({ steps: inserts(["old"]), visible: () => true });
            slices = 0;
            const applying = yield* Effect.forkChild(
              store.apply({ steps: inserts(["a", "b", "c"]), visible: () => true }),
            );
            yield* Deferred.await(second);
            yield* Fiber.interrupt(applying);
            expect(store.report().state).toBe("open");
            const keptNotes = yield* read(notes);
            expect(keptNotes).toEqual(["old"]);
            expect(store.stage(notes)).toEqual(["old"]);
          }).pipe(Effect.scoped),
      );

      it.effect(
        "opens the file again when the rollback of a failed apply fails, and keeps the last good replica readable",
        () =>
          Effect.gen(function* () {
            const faults: Faults = { failing: false, opens: 0 };
            const { store, read } = yield* openStore({ faults });
            yield* store.apply({ steps: inserts(["good"]), visible: () => true });
            const before = yield* read((db) => db);
            faults.failing = true;
            const failure = yield* Effect.flip(
              store.apply({ steps: inserts(["lost"]), visible: () => true }),
            );
            faults.failing = false;
            expect(failure).toMatchObject({
              _tag: "storage",
              message: stringContaining("could not commit the apply"),
            });
            expect(faults.opens).toBe(2);
            expect(store.report().state).toBe("open");
            const after = yield* read((db) => ({
              same: db === before,
              notes: notes(db),
            }));
            expect(after).toEqual({ same: false, notes: ["good"] });
            yield* store.apply({ steps: inserts(["next"]), visible: () => true });
            const appendedNotes = yield* read(notes);
            expect(appendedNotes).toEqual(["good", "next"]);
          }).pipe(Effect.scoped),
      );

      it.effect(
        "reports the store as closed when the file does not open again after a failed rollback, and fails each borrow",
        () =>
          Effect.gen(function* () {
            const faults: Faults = { failing: false, opens: 0 };
            const { store, read } = yield* openStore({ faults });
            yield* store.apply({ steps: inserts(["good"]), visible: () => true });
            faults.failing = true;
            faults.refusing = true;
            yield* Effect.flip(
              store.apply({ steps: inserts(["lost"]), visible: () => true }),
            );
            expect(store.report().state).toBe("unavailable");
            const error = yield* Effect.flip(read(notes));
            expect(error).toMatchObject({
              _tag: "DbUnavailable",
            });
            faults.failing = false;
            faults.refusing = false;
            yield* store.open;
            const reopenedNotes = yield* read(notes);
            expect(reopenedNotes).toEqual(["good"]);
          }).pipe(Effect.scoped),
      );

    }

    it.effect(
      "reports the store as closed when its client cannot be served after the open, and opens it once the file is whole again",
      () =>
        Effect.gen(function* () {
          const place = yield* closedReplica((store) =>
            Effect.sync(() =>
              store.stage((db) =>
                db.run("alter table settings rename to settingsAway"),
              ),
            ),
          );
          const { store, driver, read } = yield* openStore({
            place,
            opened: false,
          });
          yield* Effect.flip(store.open);
          expect(store.report().state).toBe("unavailable");
          yield* Effect.acquireUseRelease(
            Effect.sync(() => driver.open(FILE)),
            (repair) =>
              Effect.sync(() =>
                repair.exec("alter table settingsAway rename to settings"),
              ),
            (repair) => Effect.sync(() => repair.close()),
          );
          yield* store.open;
          expect(store.report().state).toBe("open");
          const getResult = yield* read((db) =>
              db.get("select 1 from sqlite_master where name = 'settings'"),
            );
          expect(
            getResult,
          ).toBeDefined();
        }).pipe(Effect.scoped),
    );

    it.effect(
      "keeps the handle of an open that is interrupted, so the replica stays open and readable",
      () =>
        Effect.gen(function* () {
          const faults: Faults = { failing: false, opens: 0 };
          const place = yield* closedReplica(() => Effect.void);
          const { store, read } = yield* openStore({
            faults,
            place,
            opened: false,
          });
          const opening = yield* Effect.forkChild(store.open);
          faults.onOpen = () => opening.interruptUnsafe();
          const exit = yield* Fiber.await(opening);
          faults.onOpen = undefined;
          expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
            true,
          );
          expect(store.report().state).toBe("open");
          expect(faults.opens).toBe(1);
          expect(faults.closes ?? 0).toBe(0);
          const getResult = yield* read((db) => db.get("select 1 from sqlite_master limit 1"));
          expect(
            getResult,
          ).toBeDefined();
        }).pipe(Effect.scoped),
    );

    if (!suite.driverCasesOnly) {
      it.effect(
        "opens the file again after a staging write whose rollback fails, once the held borrow lets go, and answers the status from the last commit meanwhile",
        () =>
          Effect.gen(function* () {
            const faults: Faults = { failing: false, opens: 0 };
            const { store, read } = yield* openStore({ faults });
            store.stage((db) =>
              db.run("insert into storeNotes (body) values ('kept')"),
            );
            const before = yield* store.libraries;
            const pin = yield* Scope.make();
            const pinned = yield* Scope.provide(store.borrow, pin);
            faults.stageRollbackFails = true;
            faults.failing = true;
            expect(() =>
              store.stage((db) => {
                db.run("insert into storeNotes (body) values ('half')");
                db.run(
                  "insert into replicaSyncMeta (key, value) values ('zoteroLocale', 'uncommitted')",
                );
                throw new Error("the second write failed");
              }),
            ).toThrow("the second write failed");
            faults.stageRollbackFails = false;
            expect(store.report().waitingForReaders).toBe(true);
            expect(notes(pinned)).toContain("kept");
            const libraries = yield* store.libraries;
            expect(libraries).toEqual(before);
            expect(() => store.stage(notes)).toThrow();
            const opening = yield* Effect.forkChild(store.open, {
              startImmediately: true,
            });
            expect(opening.pollUnsafe()).toBeUndefined();
            yield* Scope.close(pin, Exit.void);
            yield* Fiber.join(opening);
            faults.failing = false;
            expect(faults.opens).toBe(2);
            const keptNotes = yield* read(notes);
            expect(keptNotes).toEqual(["kept"]);
            expect((yield* store.libraries).zoteroLocale).toBeNull();
            store.stage((db) =>
              db.run("insert into storeNotes (body) values ('whole')"),
            );
            const stagedNotes = yield* read(notes);
            expect(stagedNotes).toEqual(["kept", "whole"]);
          }).pipe(Effect.scoped),
      );

      it.effect(
        "publishes a commit whose client renewal fails by opening the file again, then sends the change event and serves the new rows on a new client",
        () =>
          Effect.gen(function* () {
            const faults: Faults = { failing: false, opens: 0 };
            let commits = 0;
            const { store, read } = yield* openStore({ faults });
            yield* store.apply({ steps: inserts(["old"]), visible: () => true });
            const before = yield* read((db) => db);
            faults.renewFails = true;
            const changed = yield* store.apply({
              steps: inserts(["new"]),
              visible: () => true,
              onCommit: Effect.sync(() => {
                commits++;
              }),
            });
            faults.renewFails = false;
            expect(changed).toBe(true);
            expect(commits).toBe(1);
            expect(faults.opens).toBe(2);
            const afterRenew = yield* read((db) => ({ same: db === before, notes: notes(db) }));
            expect(
              afterRenew,
            ).toEqual({ same: false, notes: ["old", "new"] });
          }).pipe(Effect.scoped),
      );

      it.effect(
        "makes the store unavailable and tells the source once when a committed apply cannot be published, and keeps the commit for the next open",
        () =>
          Effect.gen(function* () {
            const faults: Faults = { failing: false, opens: 0 };
            const unavailable: unknown[] = [];
            let commits = 0;
            const { store, read } = yield* openStore({
              faults,
              onUnavailable: (problem) =>
                Effect.sync(() => void unavailable.push(problem)),
            });
            yield* store.apply({ steps: inserts(["old"]), visible: () => true });
            faults.renewFails = true;
            faults.refusing = true;
            const error = yield* Effect.flip(
                store.apply({
                  steps: inserts(["new"]),
                  visible: () => true,
                  onCommit: Effect.sync(() => {
                    commits++;
                  }),
                }),
              );
            expect(
              error,
            ).toMatchObject({ _tag: "storage" });
            expect(commits).toBe(0);
            expect(unavailable).toEqual([
              expect.objectContaining({ _tag: "storage" }),
            ]);
            const readError = yield* Effect.flip(read(notes));
            expect(readError).toMatchObject({
              _tag: "DbUnavailable",
            });
            faults.renewFails = false;
            faults.refusing = false;
            yield* store.open;
            const reopenedNotes = yield* read(notes);
            expect(reopenedNotes).toEqual(["old", "new"]);
          }).pipe(Effect.scoped),
      );

      it.effect(
        "admits no new borrow after a failed staging rollback until the recovery ends, also once the hold-back has passed",
        () =>
          Effect.gen(function* () {
            const faults: Faults = { failing: false, opens: 0 };
            const { store, read } = yield* openStore({ faults });
            store.stage((db) =>
              db.run("insert into storeNotes (body) values ('kept')"),
            );
            const pin = yield* Scope.make();
            yield* Scope.provide(store.borrow, pin);
            faults.stageRollbackFails = true;
            faults.failing = true;
            expect(() =>
              store.stage((db) => {
                db.run("insert into storeNotes (body) values ('half')");
                throw new Error("the second write failed");
              }),
            ).toThrow("the second write failed");
            faults.stageRollbackFails = false;
            yield* TestClock.adjust("1 second");
            const late = yield* Effect.forkChild(read(notes), {
              startImmediately: true,
            });
            yield* TestClock.adjust("1 second");
            expect(late.pollUnsafe()).toBeUndefined();
            yield* Scope.close(pin, Exit.void);
            const lateResult = yield* Fiber.join(late);
            expect(lateResult).toEqual(["kept"]);
            faults.failing = false;
          }).pipe(Effect.scoped),
      );

      it.effect(
        "tells the source that the store is unavailable when the file does not open again after a failed staging rollback",
        () =>
          Effect.gen(function* () {
            const faults: Faults = { failing: false, opens: 0 };
            const unavailable: unknown[] = [];
            const { store, read } = yield* openStore({
              faults,
              onUnavailable: (problem) =>
                Effect.sync(() => void unavailable.push(problem)),
            });
            faults.stageRollbackFails = true;
            faults.failing = true;
            faults.refusing = true;
            expect(() =>
              store.stage((db) => {
                db.run("insert into storeNotes (body) values ('half')");
                throw new Error("the second write failed");
              }),
            ).toThrow("the second write failed");
            const error = yield* Effect.flip(read(notes));
            expect(error).toMatchObject({
              _tag: "DbUnavailable",
            });
            expect(unavailable).toEqual([
              expect.objectContaining({ _tag: "storage" }),
            ]);
            faults.stageRollbackFails = false;
            faults.failing = false;
            faults.refusing = false;
          }).pipe(Effect.scoped),
      );

      it.effect(
        "logs a failed close of the broken handle when it opens the file again",
        () =>
          Effect.gen(function* () {
            const logs = yield* Effect.acquireDisposable(
              Effect.sync(() => captureLogRecords()),
            );
            const faults: Faults = { failing: false, opens: 0 };
            const { store } = yield* openStore({ faults });
            faults.failing = true;
            faults.closeFails = true;
            yield* Effect.flip(
              store.apply({ steps: inserts(["lost"]), visible: () => true }),
            );
            faults.failing = false;
            faults.closeFails = false;
            expect(
              logs.records
                .filter(({ level }) => level === "warning")
                .map(({ rawMessage }) => rawMessage),
            ).toContainEqual(expect.stringContaining("could not close"));
          }).pipe(Effect.scoped),
      );

      it.effect(
        "answers the libraries of the newest commit during a recovery, with no status request after the commit",
        () =>
          Effect.gen(function* () {
            const faults: Faults = { failing: false, opens: 0 };
            const { store, read } = yield* openStore({ faults });
            yield* store.apply({
              steps: inserts(["a"], (db) =>
                db.run(
                  `insert into replicaSyncMeta (key, value) values ('zoteroLocale', '${MARKER}')`,
                ),
              ),
              visible: () => true,
            });
            const pin = yield* Scope.make();
            yield* Scope.provide(store.borrow, pin);
            faults.stageRollbackFails = true;
            faults.failing = true;
            expect(() =>
              store.stage(() => {
                throw new Error("the write failed");
              }),
            ).toThrow("the write failed");
            faults.stageRollbackFails = false;
            expect((yield* store.libraries).zoteroLocale).toBe(MARKER);
            yield* Scope.close(pin, Exit.void);
            yield* read(notes);
            faults.failing = false;
          }).pipe(Effect.scoped),
      );

    }

    it.effect(
      "lists only the libraries that an apply committed: a staged new group is absent, and a committed library stays",
      () =>
        Effect.gen(function* () {
          const committedList = (store: ReplicaStore) =>
            Effect.map(store.libraries, ({ libraries }) =>
              libraries.map(({ library }) => `${library.type}:${library.id}`),
            );
          const place = yield* closedReplica((store) =>
            Effect.gen(function* () {
              store.stage((db) => {
                db.run(
                  "insert into replicaSyncLibraries (libraryType, remoteID, state, sinceVersion, lastSync) values ('group', 8, 'idle', 3, 1000)",
                );
                beginLibraryPass(db, {
                  library: { type: "group", id: 7 },
                  sinceVersion: 0,
                  targetVersion: 5,
                });
              });
              yield* store.apply({
                steps: inserts(["seen"]),
                visible: () => true,
              });
              const committedListResult = yield* committedList(store);
              expect(committedListResult).toEqual(["group:8"]);
            }),
          );
          const { store } = yield* openStore({ place, opened: false });
          yield* store.open;
          const committedListResult = yield* committedList(store);
          expect(committedListResult).toEqual(["group:8"]);
        }).pipe(Effect.scoped),
    );

    if (!suite.driverCasesOnly) {
      it.effect(
        "reads the last commit again when a download ends, so the sync time of an unchanged library is current",
        () =>
          Effect.gen(function* () {
            const { store } = yield* openStore();
            const library = { type: "user", id: 42 } as const;
            const syncedAt = (at: number) =>
              store.stage((db) =>
                recordUnchanged(db, library, toInstant(DateTime.makeUnsafe(at))),
              );
            syncedAt(1_000);
            yield* store.apply({ steps: inserts(["a"]), visible: () => true });
            syncedAt(2_000);
            yield* store.downloadEnded;
            expect(
              (yield* store.libraries).libraries.map((entry) =>
                entry.lastSync?.epochMilliseconds,
              ),
            ).toEqual([2_000]);
          }).pipe(Effect.scoped),
      );

      it.effect(
        "runs a staging write while a reader holds a borrow, as one transaction that a failure undoes",
        () =>
          Effect.gen(function* () {
            const { store } = yield* openStore();
            const pin = yield* Scope.make();
            const pinned = yield* Scope.provide(store.borrow, pin);
            store.stage((db) =>
              db.run("insert into storeNotes (body) values ('staged')"),
            );
            expect(notes(pinned)).toEqual(["staged"]);
            expect(() =>
              store.stage((db) => {
                db.run("insert into storeNotes (body) values ('half')");
                throw new Error("the second write failed");
              }),
            ).toThrow("the second write failed");
            expect(notes(pinned)).toEqual(["staged"]);
            yield* Scope.close(pin, Exit.void);
          }).pipe(Effect.scoped),
      );

      it.effect("accepts only a synchronous staging write", () =>
        Effect.gen(function* () {
          const { store } = yield* openStore();
          expectTypeOf<(db: ZoteroWriteDatabase) => Promise<void>>().not.toExtend<
            Parameters<typeof store.stage<Promise<void>>>[0]
          >();
          expectTypeOf<(db: ZoteroWriteDatabase) => Promise<undefined>>().not.toExtend<
            Parameters<typeof store.stage<void>>[0]
          >();
          expectTypeOf<(db: ZoteroWriteDatabase) => void | Promise<void>>().not.toExtend<
            Parameters<typeof store.stage<void | Promise<void>>>[0]
          >();
          expectTypeOf<(db: ZoteroWriteDatabase) => void>().toExtend<
            Parameters<typeof store.stage<void>>[0]
          >();
          expect(store.stage(() => 1)).toBe(1);
        }).pipe(Effect.scoped),
      );

    }

    it.effect(
      "fails the open with a storage problem when the libraries or the identity cannot be read, and applies nothing on that file",
      () =>
        Effect.gen(function* () {
          for (const [table, away, stand] of [
            ["replicaSyncLibraries", "librariesAway", "(unrelated integer)"],
            ["settings", "settingsAway", null],
          ] as const) {
            const place = yield* closedReplica((store) =>
              Effect.sync(() =>
                store.stage((db) => {
                  db.run(`alter table ${table} rename to ${away}`);
                  if (stand) db.run(`create table ${table} ${stand}`);
                }),
              ),
            );
            const { store, driver, read } = yield* openStore({
              place,
              opened: false,
            });
            const error = yield* Effect.flip(store.open);
            expect(error).toMatchObject({
              _tag: "storage",
            });
            const librariesError = yield* Effect.flip(store.libraries);
            expect(librariesError).toMatchObject({
              _tag: "storage",
            });
            const applyError = yield* Effect.flip(
                store.apply({ steps: inserts(["never"]), visible: () => true }),
              );
            expect(
              applyError,
            ).toMatchObject({ _tag: "storage" });
            yield* Effect.acquireUseRelease(
              Effect.sync(() => driver.open(FILE)),
              (repair) =>
                Effect.sync(() => {
                  if (stand) repair.exec(`drop table ${table}`);
                  repair.exec(`alter table ${away} rename to ${table}`);
                }),
              (repair) => Effect.sync(() => repair.close()),
            );
            yield* store.open;
            const repairedNotes = yield* read(notes);
            expect(repairedNotes).toEqual([]);
            expect((yield* store.libraries).identity).toMatchObject({
              kind: "web-api",
            });
          }
        }).pipe(Effect.scoped),
    );

    if (!suite.driverCasesOnly) {
      it.effect(
        "answers the libraries, the replica language and the identity from the last commit during an apply",
        () =>
          Effect.gen(function* () {
            const seen: unknown[] = [];
            let probe: Effect.Effect<void> = Effect.void;
            const { store } = yield* openStore({
              betweenSlices: Effect.suspend(() => probe),
            });
            const before = yield* store.libraries;
            expect(before.zoteroLocale).toBeNull();
            expect(before.identity).toMatchObject({ kind: "web-api" });
            probe = Effect.map(store.libraries, (committed) => {
              seen.push(committed);
            }).pipe(
              cannotFail("The store answers its libraries from the last commit during an apply"),
            );
            yield* store.apply({
              steps: inserts(["a", "b"], (db) => {
                db.run(
                  `insert into replicaSyncMeta (key, value) values ('zoteroLocale', '${MARKER}')`,
                );
                db.run(
                  `insert or replace into settings (setting, key, value) values ('account', 'username', '${MARKER}')`,
                );
              }),
              visible: () => true,
            });
            probe = Effect.void;
            expect(seen.length).toBeGreaterThan(0);
            for (const committed of seen) expect(committed).toEqual(before);
            const after = yield* store.libraries;
            expect(after.zoteroLocale).toBe(MARKER);
            expect(after.identity).toMatchObject({ username: MARKER });
          }).pipe(Effect.scoped),
      );

      it.effect(
        "answers a status request queued during the final writes before committing the new language",
        () =>
          Effect.gen(function* () {
            const { store } = yield* openStore({ sliceMillis: Infinity });
            const requested = yield* Deferred.make<void>();
            const answer = yield* Effect.forkChild(
              Effect.andThen(Deferred.await(requested), store.libraries),
              { startImmediately: true },
            );
            yield* store.apply({
              steps: inserts(["last"], (db) => {
                db.run(
                  `insert into replicaSyncMeta (key, value) values ('zoteroLocale', '${MARKER}')`,
                );
              }),
              onProgress: () =>
                queueMicrotask(() => Deferred.doneUnsafe(requested, Exit.void)),
              visible: () => true,
            });
            expect((yield* Fiber.join(answer)).zoteroLocale).toBeNull();
            expect((yield* store.libraries).zoteroLocale).toBe(MARKER);
          }).pipe(Effect.scoped),
      );

      it.effect(
        "keeps the client object and runs no commit step for an apply with no change that readers see",
        () =>
          Effect.gen(function* () {
            let commits = 0;
            const { store, read } = yield* openStore();
            const before = yield* read((db) => db);
            const quiet = yield* store.apply({
              steps: inserts(["unseen"]),
              visible: () => false,
              onCommit: Effect.sync(() => {
                commits++;
              }),
            });
            expect(quiet).toBe(false);
            expect(commits).toBe(0);
            const sameAfterQuiet = yield* read((db) => db === before);
            expect(sameAfterQuiet).toBe(true);
            const seen = yield* store.apply({
              steps: inserts(["seen"]),
              visible: () => true,
              onCommit: Effect.sync(() => {
                commits++;
              }),
            });
            expect(seen).toBe(true);
            expect(commits).toBe(1);
            const sameAfterSeen = yield* read((db) => db === before);
            expect(sameAfterSeen).toBe(false);
          }).pipe(Effect.scoped),
      );

      it.effect(
        "serves a file stopped before the commit that completes it only after that commit, and resumes it with its staged rows",
        () =>
          Effect.gen(function* () {
            const place = yield* Effect.promise(() => suite.place());
            yield* Effect.scoped(
              Effect.gen(function* () {
                const { store } = yield* openStore({ place, opened: false });
                yield* store.open;
                store.stage((db) => {
                  db.run(
                    "create table storeNotes (id integer primary key, body text not null)",
                  );
                  db.run("insert into storeNotes (body) values ('staged')");
                });
              }),
            );
            const { store, read } = yield* openStore({ place, opened: false });
            yield* store.open;
            expect(store.report().committed.complete).toBe(false);
            expect(store.stage(notes)).toEqual(["staged"]);
            const reader = yield* Effect.forkChild(read(notes), {
              startImmediately: true,
            });
            yield* Effect.yieldNow;
            expect(reader.pollUnsafe()).toBeUndefined();
            yield* store.apply({ steps: inserts(["closed"]), visible: () => true });
            expect(store.report().committed.complete).toBe(true);
            const readerResult = yield* Fiber.join(reader);
            expect(readerResult).toEqual(["staged", "closed"]);
          }).pipe(Effect.scoped),
      );

    }

    it.effect(
      "deletes a file with another stamp and builds an empty replica in its place",
      () =>
        Effect.gen(function* () {
          for (const mark of [0, 12_345]) {
            const place = yield* closedReplica((store) =>
              store.apply({ steps: inserts(["old"]), visible: () => true }),
            );
            const driver = yield* Effect.promise(() => place.driver());
            const handle = driver.open(FILE);
            handle.exec(`pragma user_version = ${mark}`);
            handle.close();
            driver.close();
            const { store } = yield* openStore({ place, opened: false });
            yield* store.open;
            expect(store.report().committed.complete).toBe(false);
            expect(
              store.stage((db) =>
                db.get("select 1 from sqlite_master where name = 'storeNotes'"),
              ),
            ).toBeUndefined();
            expect(
              store.stage((db) => db.get("select 1 from sqlite_master where name = 'items'")),
            ).toBeDefined();
          }
        }).pipe(Effect.scoped),
    );

    const STOPS = [
      "the served file and no build file",
      "a build file with no wave",
      "a wave whose transaction is open",
      "every wave committed and the close not started",
      "a close with its cursor set",
      "the complete bit committed with the served file still open",
      "the build file served and the old file not removed",
      "the old file removed",
    ] as const;

    const stoppedAt = (stop: number) =>
      Effect.gen(function* () {
        const place = yield* Effect.promise(() => suite.place());
        let closeStops = false;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { store } = yield* openStore({
              place,
              faults: {
                failing: false,
                opens: 0,
                ...(stop === 7 && { removeFails: FILE }),
              },
              betweenSlices: Effect.suspend(() =>
                closeStops
                  ? cannotFail(
                      "The test stops the app inside the close",
                      "the app stops inside the close",
                    )
                  : Effect.void,
              ),
            });
            yield* store.apply({ steps: inserts(["old"]), visible: () => true });
            if (stop === 1) return;
            yield* store.rebuild.begin(REBUILD);
            if (stop === 2) return;
            stageHead(store);
            stageWaves(store, stop === 3 ? 1 : WAVES.length);
            if (stop <= 4) return;
            if (stop === 5) {
              closeStops = true;
              yield* Effect.exit(store.rebuild.close(CLOSE));
              return;
            }
            if (stop === 6) {
              yield* store.borrow;
              yield* Effect.forkScoped(store.rebuild.close(CLOSE), {
                startImmediately: true,
              });
              while (!store.report().waitingForReaders) yield* Effect.yieldNow;
              return;
            }
            yield* store.rebuild.close(CLOSE);
          }),
        );
        if (stop === 3)
          return yield* Effect.promise(() =>
            place.stopsInside(
              BUILD_FILE,
              "insert into storeNotes (body) values ('wave 2')",
            ),
          );
        if (stop === 5)
          return yield* Effect.promise(() =>
            place.stopsInside(
              BUILD_FILE,
              "insert into storeNotes (body) values ('close 1')",
            ),
          );
        return place;
      });

    const freshRebuild = Effect.gen(function* () {
      const { store, read } = yield* openStore();
      yield* store.apply({ steps: inserts(["old"]), visible: () => true });
      yield* store.rebuild.begin(REBUILD);
      stageHead(store);
      stageWaves(store);
      yield* store.rebuild.close(CLOSE);
      return yield* read(rebuildRows);
    }).pipe(Effect.scoped);

    it.effect.each(STOPS.map((name, at) => [at + 1, name] as const))(
      "restarts a language rebuild stopped at %i, %s, on a whole served file, and the next sync ends with the rows of a fresh rebuild",
      ([stop]) =>
        Effect.gen(function* () {
          const reference = yield* freshRebuild;
          const place = yield* stoppedAt(stop);
          const { store, read } = yield* openStore({ place, opened: false });
          yield* store.open;
          const swapped = stop >= 6;
          const getResult = yield* read((db) => db.get("pragma integrity_check"));
          expect(getResult).toEqual({
            integrity_check: "ok",
          });
          const servedNotes = yield* read(notes);
          expect(servedNotes).toEqual(swapped ? REBUILT : ["old"]);
          expect(REPLICA_FILES.filter((file) => place.exists(file))).toEqual(
            swapped ? [BUILD_FILE] : stop === 1 ? [FILE] : [FILE, BUILD_FILE],
          );
          if (swapped) {
            const swappedRows = yield* read(rebuildRows);
            expect(swappedRows).toEqual(reference);
            return;
          }
          yield* store.rebuild.begin(REBUILD);
          stageHead(store);
          expect(stageWaves(store)).toEqual(
            stop === 3 ? WAVES.slice(1) : stop >= 4 ? [] : WAVES,
          );
          const notesDuringRebuild = yield* read(notes);
          expect(notesDuringRebuild).toEqual(["old"]);
          yield* store.rebuild.close(CLOSE);
          const rebuiltRows = yield* read(rebuildRows);
          expect(rebuiltRows).toEqual(reference);
          expect(REPLICA_FILES.filter((file) => place.exists(file))).toEqual([
            BUILD_FILE,
          ]);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "serves the complete file of the higher generation and removes the other, whichever name it has",
      () =>
        Effect.gen(function* () {
          const place = yield* stoppedAt(7);
          const faults: Faults = {
            failing: false,
            opens: 0,
            removeFails: BUILD_FILE,
          };
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { store } = yield* openStore({
                place,
                opened: false,
                faults,
              });
              yield* store.open;
              yield* store.rebuild.begin(REBUILD);
              stageHead(store);
              stageWaves(store);
              yield* store.rebuild.close({
                steps: inserts(["second rebuild"]),
                visible: () => true,
              });
            }),
          );
          expect(REPLICA_FILES.filter((file) => place.exists(file))).toEqual([
            FILE,
            BUILD_FILE,
          ]);
          const { store, read } = yield* openStore({ place, opened: false });
          yield* store.open;
          const reopenedNotes = yield* read(notes);
          expect(reopenedNotes).toEqual([...WAVES, "second rebuild"]);
          const getResult = yield* read((db) =>
              db.get(
                "select value from replicaSyncMeta where key = 'generation'",
              ),
            );
          expect(
            getResult,
          ).toEqual({ value: "3" });
          expect(REPLICA_FILES.filter((file) => place.exists(file))).toEqual([
            FILE,
          ]);
        }).pipe(Effect.scoped),
    );

    if (!suite.driverCasesOnly) {
      it.effect(
        "answers a borrow from the served file at once while a rebuild builds, and gives a borrow after the swap another database generation",
        () =>
          Effect.gen(function* () {
            const { store, read } = yield* openStore();
            yield* store.apply({ steps: inserts(["old"]), visible: () => true });
            yield* store.rebuild.begin(REBUILD);
            stageHead(store);
            stageWaves(store);
            const pin = yield* Scope.make();
            const held = yield* Scope.provide(store.borrow, pin);
            expect(notes(held)).toEqual(["old"]);
            const servedNotes = yield* read(notes);
            expect(servedNotes).toEqual(["old"]);
            const before = store.databaseGeneration(held);
            const closing = yield* Effect.forkChild(store.rebuild.close(CLOSE), {
              startImmediately: true,
            });
            while (!store.report().waitingForReaders) yield* Effect.yieldNow;
            expect(notes(held)).toEqual(["old"]);
            yield* Scope.close(pin, Exit.void);
            const closingResult = yield* Fiber.join(closing);
            expect(closingResult).toBe(true);
            const after = yield* read((db) => ({
              notes: notes(db),
              generation: store.databaseGeneration(db),
            }));
            expect(after.notes).toEqual(REBUILT);
            expect(after.generation).not.toBe(before);
          }).pipe(Effect.scoped),
      );

      it.effect(
        "answers each borrow taken between the slices of the close from the served file at once",
        () =>
          Effect.gen(function* () {
            let closing = false;
            const reads: (readonly string[] | undefined)[] = [];
            let reader: ReplicaStore | undefined;
            const { store } = yield* openStore({
              betweenSlices: Effect.suspend(() => {
                if (!closing || !reader) return Effect.void;
                return Effect.gen(function* () {
                  const read = yield* Effect.forkChild(
                    Effect.scoped(Effect.map(reader!.borrow, (db) => notes(db))),
                    { startImmediately: true },
                  );
                  const answer = read.pollUnsafe();
                  reads.push(
                    answer && Exit.isSuccess(answer) ? answer.value : undefined,
                  );
                  yield* Fiber.interrupt(read);
                });
              }),
            });
            reader = store;
            yield* store.apply({ steps: inserts(["old"]), visible: () => true });
            yield* store.rebuild.begin(REBUILD);
            stageHead(store);
            stageWaves(store);
            closing = true;
            const closeResult = yield* store.rebuild.close(CLOSE);
            expect(closeResult).toBe(true);
            closing = false;
            expect(reads.length).toBeGreaterThan(1);
            expect(new Set(reads.map((read) => JSON.stringify(read)))).toEqual(
              new Set([JSON.stringify(["old"])]),
            );
          }).pipe(Effect.scoped),
      );

    }

    it.effect(
      "serves a complete rebuild whose swap was interrupted at the next open of the same store, and removes the old file",
      () =>
        Effect.gen(function* () {
          const { store, read, place } = yield* openStore();
          yield* store.apply({ steps: inserts(["old"]), visible: () => true });
          yield* store.rebuild.begin(REBUILD);
          stageHead(store);
          stageWaves(store);
          const pin = yield* Scope.make();
          const held = yield* Scope.provide(store.borrow, pin);
          const before = store.databaseGeneration(held);
          const closing = yield* Effect.forkChild(store.rebuild.close(CLOSE), {
            startImmediately: true,
          });
          while (!store.report().waitingForReaders) yield* Effect.yieldNow;
          yield* Fiber.interrupt(closing);
          yield* Scope.close(pin, Exit.void);
          const keptNotes = yield* read(notes);
          expect(keptNotes).toEqual(["old"]);
          expect(REPLICA_FILES.filter((file) => place.exists(file))).toEqual([
            FILE,
            BUILD_FILE,
          ]);
          const openResult = yield* store.open;
          expect(openResult).toBe(true);
          const after = yield* read((db) => ({
            notes: notes(db),
            generation: store.databaseGeneration(db),
          }));
          expect(after.notes).toEqual(REBUILT);
          expect(after.generation).not.toBe(before);
          expect(REPLICA_FILES.filter((file) => place.exists(file))).toEqual([
            BUILD_FILE,
          ]);
          const reopened = yield* store.open;
          expect(reopened).toBe(false);
        }).pipe(Effect.scoped),
    );

    if (!suite.driverCasesOnly) {
      it.effect(
        "keeps the served file readable when the storage refuses a write of the rebuild, and continues the build at the next sync",
        () =>
          Effect.gen(function* () {
            const { store, read } = yield* openStore();
            yield* store.apply({ steps: inserts(["old"]), visible: () => true });
            yield* store.rebuild.begin(REBUILD);
            stageHead(store);
            stageWaves(store, 1);
            expect(() =>
              store.rebuild.stage((db) => {
                db.run("insert into storeNotes (body) values ('wave 2')");
                throw new Error("database or disk is full");
              }),
            ).toThrow("database or disk is full");
            const keptNotes = yield* read(notes);
            expect(keptNotes).toEqual(["old"]);
            expect(store.report().committed.complete).toBe(true);
            yield* store.rebuild.begin(REBUILD);
            stageHead(store);
            expect(stageWaves(store)).toEqual(WAVES.slice(1));
            yield* store.rebuild.close(CLOSE);
            const rebuiltNotes = yield* read(notes);
            expect(rebuiltNotes).toEqual(REBUILT);
          }).pipe(Effect.scoped),
      );

      it.effect(
        "keeps the served file readable when the rollback of a failed rebuild write fails, drops the rebuild, and builds it again at the next sync",
        () =>
          Effect.gen(function* () {
            const faults: Faults = { failing: false, opens: 0 };
            const { store, read } = yield* openStore({ faults });
            yield* store.apply({ steps: inserts(["old"]), visible: () => true });
            yield* store.rebuild.begin(REBUILD);
            stageHead(store);
            stageWaves(store, 1);
            faults.stageRollbackFails = true;
            faults.failing = true;
            expect(() =>
              store.rebuild.stage((db) => {
                db.run("insert into storeNotes (body) values ('wave 2')");
                throw new Error("database or disk is full");
              }),
            ).toThrow("database or disk is full");
            faults.stageRollbackFails = false;
            faults.failing = false;
            const keptNotes = yield* read(notes);
            expect(keptNotes).toEqual(["old"]);
            expect(store.report().committed.complete).toBe(true);
            yield* store.rebuild.begin(REBUILD);
            stageHead(store);
            stageWaves(store);
            yield* store.rebuild.close(CLOSE);
            const rebuiltNotes = yield* read(notes);
            expect(rebuiltNotes).toEqual(REBUILT);
          }).pipe(Effect.scoped),
      );

      it.effect(
        "keeps the served file readable when the close of a rebuild fails and its rollback fails too, drops the rebuild, and builds it again at the next sync",
        () =>
          Effect.gen(function* () {
            const faults: Faults = { failing: false, opens: 0 };
            const { store, read } = yield* openStore({ faults });
            yield* store.apply({ steps: inserts(["old"]), visible: () => true });
            yield* store.rebuild.begin(REBUILD);
            stageHead(store);
            stageWaves(store);
            faults.failing = true;
            const failed = yield* Effect.exit(store.rebuild.close(CLOSE));
            faults.failing = false;
            expect(Exit.isFailure(failed)).toBe(true);
            const keptNotes = yield* read(notes);
            expect(keptNotes).toEqual(["old"]);
            expect(store.report().committed.complete).toBe(true);
            yield* store.rebuild.begin(REBUILD);
            stageHead(store);
            stageWaves(store);
            yield* store.rebuild.close(CLOSE);
            const rebuiltNotes = yield* read(notes);
            expect(rebuiltNotes).toEqual(REBUILT);
          }).pipe(Effect.scoped),
      );

    }

    it.effect(
      "removes the build file when the rebuild is dropped, and keeps the served file",
      () =>
        Effect.gen(function* () {
          const { store, read, place } = yield* openStore();
          yield* store.apply({ steps: inserts(["old"]), visible: () => true });
          yield* store.rebuild.begin(REBUILD);
          stageHead(store);
          stageWaves(store, 1);
          expect(place.exists(BUILD_FILE)).toBe(true);
          yield* store.rebuild.drop;
          expect(REPLICA_FILES.filter((file) => place.exists(file))).toEqual([
            FILE,
          ]);
          yield* store.apply({ steps: inserts(["new"]), visible: () => true });
          const appendedNotes = yield* read(notes);
          expect(appendedNotes).toEqual(["old", "new"]);
        }).pipe(Effect.scoped),
    );

    if (!suite.driverCasesOnly) {
      it.effect(
        "empties the replica into a new one in the same file once no borrow is held",
        () =>
          Effect.gen(function* () {
            const { store, read } = yield* openStore();
            yield* store.apply({ steps: inserts(["gone"]), visible: () => true });
            const pin = yield* Scope.make();
            yield* Scope.provide(store.borrow, pin);
            let announced = false;
            const emptying = yield* Effect.forkChild(
              store.empty(Effect.sync(() => void (announced = true))),
              { startImmediately: true },
            );
            expect(store.report().waitingForReaders).toBe(true);
            expect(announced).toBe(false);
            yield* Scope.close(pin, Exit.void);
            yield* Fiber.join(emptying);
            expect(announced).toBe(true);
            expect(store.report().committed.complete).toBe(false);
            yield* store.apply({ steps: inserts([]), visible: () => true });
            const getResult = yield* read((db) =>
                db.get("select 1 from sqlite_master where name = 'storeNotes'"),
              );
            expect(
              getResult,
            ).toBeUndefined();
          }).pipe(Effect.scoped),
      );

    }

    it.effect(
      "removes the replica file once no borrow is held",
      () =>
        Effect.gen(function* () {
          const { store, place, file } = yield* openStore();
          yield* store.apply({ steps: inserts(["gone"]), visible: () => true });
          const pin = yield* Scope.make();
          yield* Scope.provide(store.borrow, pin);
          const removing = yield* Effect.forkChild(store.remove(), {
            startImmediately: true,
          });
          expect(store.report().waitingForReaders).toBe(true);
          expect(place.exists(file)).toBe(true);
          yield* Scope.close(pin, Exit.void);
          yield* Fiber.join(removing);
          expect(store.report().state).toBe("closed");
          expect(place.exists(file)).toBe(false);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "removes the journal and WAL files that a closed replica left",
      () =>
        Effect.gen(function* () {
          const place = yield* closedReplica((store) =>
            Effect.asVoid(
              store.apply({ steps: inserts(["gone"]), visible: () => true }),
            ),
          );
          const { store } = yield* openStore({ place, opened: false });
          place.leaveSidecars(FILE);
          const names = [FILE, `${FILE}-journal`, `${FILE}-wal`];
          for (const name of names)
            expect(place.exists(name)).toBe(true);
          yield* store.remove();
          for (const name of names)
            expect(place.exists(name)).toBe(false);
        }).pipe(Effect.scoped),
    );

    it.effect(
      "tells its observer the statements and changed rows of each staging write and each apply",
      () =>
        Effect.gen(function* () {
          const seen: string[] = [];
          const { store } = yield* openStore({
            observer: {
              staged: ({ statements, changes }) =>
                void seen.push(`stage ${statements} ${changes}`),
              applied: ({ statements, changes }) =>
                void seen.push(`apply ${statements} ${changes}`),
            },
          });
          seen.length = 0;
          store.stage((db) => {
            db.run("insert into storeNotes (body) values ('x'), ('y')");
            db.run("update storeNotes set body = body || '!'");
          });
          expect(store.stage(notes)).toEqual(["x!", "y!"]);
          yield* store.apply({
            steps: inserts(["a", "b", "c"]),
            visible: () => true,
          });
          expect(seen).toEqual([
            "stage 4 4",
            "stage 3 0",
            `apply ${5 + suite.applyMaintenanceStatements} 3`,
          ]);
        }).pipe(Effect.scoped),
    );

    if (!suite.driverCasesOnly) {
      it.effect(
        "times each apply from begin to commit, and the read gate from its close to its reopen",
        () =>
          Effect.gen(function* () {
            const { store } = yield* openStore({
              betweenSlices: Effect.sleep("10 millis"),
            });
            expect(store.report().lastApply).toBeNull();
            const applying = yield* Effect.forkChild(
              store.apply({
                steps: inserts(["b", "c", "d"]),
                visible: () => true,
                onCommit: Effect.sleep("5 millis"),
              }),
              { startImmediately: true },
            );
            yield* TestClock.adjust("45 millis");
            yield* Fiber.join(applying);
            expect(store.report().lastApply).toMatchObject({
              sequence: 1,
              applyMillis: 40,
              closedMillis: 45,
            });
          }).pipe(Effect.scoped),
      );

      it.effect(
        "counts the drain of a short borrow in the time that the gate stays closed, and leaves out a borrow longer than the hold-back",
        () =>
          Effect.gen(function* () {
            const { store } = yield* openStore({
              betweenSlices: Effect.sleep("10 millis"),
            });
            const pinnedApply = (held: `${number} millis`) =>
              Effect.gen(function* () {
                const pin = yield* Scope.make();
                yield* Scope.provide(store.borrow, pin);
                const applying = yield* Effect.forkChild(
                  store.apply({ steps: inserts(["e"]), visible: () => true }),
                  { startImmediately: true },
                );
                yield* TestClock.adjust(held);
                yield* Scope.close(pin, Exit.void);
                yield* TestClock.adjust("20 millis");
                yield* Fiber.join(applying);
                return store.report().lastApply!.closedMillis;
              });
            const pinnedApplyResult = yield* pinnedApply("15 millis");
            expect(pinnedApplyResult).toBe(35);
            const longHoldClosed = yield* pinnedApply("35 millis");
            expect(longHoldClosed).toBe(20);
          }).pipe(Effect.scoped),
      );

      it.effect(
        "records the times of a committed apply when an interrupt comes during its change event",
        () =>
          Effect.gen(function* () {
            const { store } = yield* openStore();
            const reached = yield* Deferred.make<void>();
            const release = yield* Deferred.make<void>();
            const applying = yield* Effect.forkChild(
              store.apply({
                steps: inserts(["kept"]),
                visible: () => true,
                onCommit: Effect.andThen(
                  Deferred.succeed(reached, undefined),
                  Deferred.await(release),
                ),
              }),
              { startImmediately: true },
            );
            yield* Deferred.await(reached);
            const interrupting = yield* Effect.forkChild(
              Fiber.interrupt(applying),
              { startImmediately: true },
            );
            yield* Deferred.succeed(release, undefined);
            yield* Fiber.join(interrupting);
            expect(store.report().lastApply).toMatchObject({ sequence: 1 });
          }).pipe(Effect.scoped),
      );

      it.effect(
        "publishes a commit before it tells the observer, so a failed measurement keeps the new state readable",
        () =>
          Effect.gen(function* () {
            let announced = false;
            const { store, read } = yield* openStore({
              observer: {
                staged: () => undefined,
                applied: () => {
                  throw new Error("the measurement failed");
                },
              },
            });
            const exit = yield* Effect.exit(
              store.apply({
                steps: inserts(["kept"]),
                visible: () => true,
                onCommit: Effect.sync(() => void (announced = true)),
              }),
            );
            expect(Exit.isFailure(exit)).toBe(true);
            expect(announced).toBe(true);
            const keptNotes = yield* read(notes);
            expect(keptNotes).toEqual(["kept"]);
          }).pipe(Effect.scoped),
      );
      it.effect(
        "keeps a published apply served and readable when the checkpoint after it fails, and names a storage problem until a checkpoint succeeds",
        () =>
          Effect.gen(function* () {
            const faults: Faults = { failing: false, opens: 0 };
            let atCommit: unknown = "not published";
            const { store, read } = yield* openStore({ faults });
            faults.checkpointFails = true;
            const changed = yield* store.apply({
              steps: inserts(["published"]),
              visible: () => true,
              onCommit: Effect.sync(() => {
                atCommit = store.report().fileProblem;
              }),
            });
            expect(changed).toBe(true);
            expect(atCommit).toBeNull();
            const publishedNotes = yield* read(notes);
            expect(publishedNotes).toEqual(["published"]);
            expect(store.report().fileProblem).toMatchObject({
              _tag: "storage",
              message: stringContaining("checkpoint"),
            });
            faults.checkpointFails = false;
            yield* store.downloadEnded;
            expect(store.report().fileProblem).toBeNull();
            expect(faults.opens).toBe(1);
          }).pipe(Effect.scoped),
      );

      it.effect(
        "forgets the checkpoint problem of a replica file once that file is removed",
        () =>
          Effect.gen(function* () {
            const faults: Faults = { failing: false, opens: 0 };
            const { store } = yield* openStore({ faults });
            faults.checkpointFails = true;
            yield* store.apply({ steps: inserts(["kept"]), visible: () => true });
            expect(store.report().fileProblem).not.toBeNull();
            yield* store.empty();
            expect(store.report().fileProblem).toBeNull();
          }).pipe(Effect.scoped),
      );
    }
  });
}
