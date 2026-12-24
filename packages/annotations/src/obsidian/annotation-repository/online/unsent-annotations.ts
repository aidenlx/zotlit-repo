import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import type { UnsentStore } from "#core/unsent-annotation/store.ts";
import {
  Context,
  Effect,
  Fiber,
  FiberHandle,
  Layer,
  PubSub,
  Schema,
  Semaphore,
  Stream,
} from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import type { UnsentSummary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";

import {
  hasQuestion,
  isCovered,
  nextStep,
} from "#core/unsent-annotation/model.ts";

export class UnsentStoreFailed extends Schema.TaggedError<
  UnsentStoreFailed,
  { readonly brand: unique symbol }
>()("UnsentStoreFailed", { cause: Schema.Defect() }) {}

export interface UnsentChange {
  readonly before: UnsentAnnotation | null;
  /** `null`: the replica shows it, or the user removed it. */
  readonly after: UnsentAnnotation | null;
  /** One of many quick changes. The change without this comes with the store. */
  readonly typing?: true;
}

type UnsentEvent = (record: UnsentAnnotation | null) => UnsentAnnotation | null;

export interface UnsentTarget {
  readonly userID: number;
  readonly key: string;
  /** The version of the library that the replica shows. */
  readonly replicaVersion: number;
}

const STORE_TYPED_DELAY = "500 millis";

/**
 * The one owner of the store. Each change is on the disk before it shows. Only
 * typed words show at once, and the disk follows.
 */
export class UnsentAnnotations extends Context.Service<
  UnsentAnnotations,
  {
    readonly loaded: Effect.Effect<void, UnsentStoreFailed>;
    /** Empty until `loaded`, and the same array until a record changes. */
    readonly records: Effect.Effect<readonly UnsentAnnotation[]>;
    find(userID: number, key: string): Effect.Effect<UnsentAnnotation | null>;
    /**
     * Gives the change of the last run of `event`, or `null` when that run gave
     * `null`. `event` runs again when typed words came in during the write.
     */
    change(
      target: UnsentTarget,
      event: UnsentEvent,
    ): Effect.Effect<UnsentChange | null, UnsentStoreFailed>;
    /** Like `change`, but it does not wait for the disk or a `change` that runs. */
    changeTyped(
      target: UnsentTarget,
      event: UnsentEvent,
    ): Effect.Effect<UnsentChange | null, UnsentStoreFailed>;
    /** Puts all typed words on the disk now. `notStored` tells of a failure. */
    readonly storeTyped: Effect.Effect<void>;
    notStored(userID: number | null, key: string): Effect.Effect<boolean>;
    /** Removes the records that the replica shows at `replicaVersion`. */
    retire(
      userID: number,
      attachmentKey: string,
      replicaVersion: number,
    ): Effect.Effect<void>;
    /** Fails when the store does not open: the number is then unknown, not 0. */
    summary(
      userID: number | null,
    ): Effect.Effect<UnsentSummary, UnsentStoreFailed>;
    removeAll(userID: number): Effect.Effect<void, UnsentStoreFailed>;
    readonly changes: Stream.Stream<UnsentChange>;
  }
>()("zotlit/annotation-repository/UnsentAnnotations") {}

const storing = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => UnsentStoreFailed.make({ cause }),
  });

const idOf = (userID: number | null, key: string) => `${userID}/${key}`;

export const givenUp = (record: UnsentAnnotation): UnsentAnnotation => ({
  ...record,
  wish: { kind: "absent" },
});

export const layerUnsentAnnotations = (
  openStore: () => Promise<UnsentStore>,
  options: {
    /** The app can end after each of these. */
    readonly hides?: Stream.Stream<unknown>;
  } = {},
): Layer.Layer<UnsentAnnotations> =>
  Layer.effect(
    UnsentAnnotations,
    Effect.gen(function* () {
      const records = new Map<string, UnsentAnnotation>();
      let list: readonly UnsentAnnotation[] = [];
      const changes = yield* PubSub.unbounded<UnsentChange>();
      yield* Effect.addFinalizer(() => PubSub.shutdown(changes));
      const oneAtATime = yield* Semaphore.make(1);
      const typed = new Map<
        string,
        Pick<UnsentTarget, "userID" | "key"> &
          Pick<UnsentChange, "before"> & { failed: boolean }
      >();
      const timer = yield* FiberHandle.make();

      const recordAt = (id: string) => records.get(id) ?? null;
      const changeOf = (
        { userID, key, replicaVersion }: UnsentTarget,
        event: UnsentEvent,
      ): UnsentChange | null => {
        const before = recordAt(idOf(userID, key));
        const next = event(before);
        if (next === null) return null;
        if (next === before) return { before, after: before };
        return { before, after: isCovered(next, replicaVersion) ? null : next };
      };
      const write = (
        store: UnsentStore,
        { userID, key }: Pick<UnsentTarget, "userID" | "key">,
        record: UnsentAnnotation | null,
      ) =>
        storing(() => (record ? store.put(record) : store.remove(userID, key)));
      const show = (id: string, after: UnsentAnnotation | null) => {
        if (after) records.set(id, after);
        else records.delete(id);
        list = [...records.values()];
      };
      const announce = (change: UnsentChange) =>
        change.before || change.after
          ? PubSub.publish(changes, change)
          : Effect.void;

      const writeTyped = Effect.fnUntraced(function* (store: UnsentStore) {
        for (const [id, words] of typed) {
          const record = recordAt(id);
          const stored = yield* Effect.exit(write(store, words, record));
          if (stored._tag === "Failure") {
            words.failed = true;
            yield* Effect.logError("Typed words not stored", stored.cause);
          } else if (recordAt(id) !== record) continue;
          else typed.delete(id);
          yield* announce({ before: words.before, after: record });
        }
      });
      const storeTyped = (store: UnsentStore) =>
        writeTyped(store).pipe(
          oneAtATime.withPermits(1),
          Effect.uninterruptible,
        );

      const opening = yield* Effect.gen(function* () {
        const store = yield* Effect.acquireDisposable(storing(openStore));
        yield* Effect.addFinalizer(() => storeTyped(store));
        for (const record of yield* storing(() => store.all()))
          records.set(idOf(record.userID, record.key), record);
        list = [...records.values()];
        return store;
      }).pipe(
        Effect.tapCause((cause) =>
          Effect.logError("The unsent annotations did not open", cause),
        ),
        Effect.forkScoped,
      );
      const opened = Fiber.join(opening);
      yield* forkEach(options.hides ?? Stream.empty, () =>
        Effect.flatMap(opened, (store) => storeTyped(store)),
      );

      const change: UnsentAnnotations["Service"]["change"] = Effect.fn(
        "UnsentAnnotations.change",
      )(function* (target, event) {
        const store = yield* opened;
        const id = idOf(target.userID, target.key);
        return yield* Effect.gen(function* () {
          for (let written = false; ; written = true) {
            const made = changeOf(target, event);
            if (!made || made.after === made.before) {
              if (written) yield* writeTyped(store);
              return made;
            }
            yield* write(store, target, made.after);
            if (recordAt(id) !== made.before) continue;
            const { before } = typed.get(id) ?? made;
            typed.delete(id);
            show(id, made.after);
            yield* announce({ before, after: made.after });
            return made;
          }
        }).pipe(oneAtATime.withPermits(1), Effect.uninterruptible);
      });

      const changeTyped: UnsentAnnotations["Service"]["changeTyped"] =
        Effect.fnUntraced(function* (target, event) {
          const store = yield* opened;
          const { userID, key } = target;
          const id = idOf(userID, key);
          const made = changeOf(target, event);
          if (!made || made.after === made.before) return made;
          const { before } = typed.get(id) ?? made;
          typed.set(id, { userID, key, before, failed: false });
          show(id, made.after);
          yield* announce({ ...made, typing: true });
          yield* FiberHandle.run(
            timer,
            Effect.sleep(STORE_TYPED_DELAY).pipe(
              Effect.andThen(storeTyped(store)),
              Effect.repeat({
                while: () => [...typed.values()].some(({ failed }) => !failed),
              }),
            ),
            { onlyIfMissing: true },
          );
          return made;
        });

      const remove = (
        record: UnsentAnnotation,
        ends: (held: UnsentAnnotation) => boolean = () => true,
      ) =>
        change({ ...record, replicaVersion: Infinity }, (held) =>
          held && ends(held) ? givenUp(held) : null,
        );

      const ownedBy = (userID: number | null) =>
        list.filter((record) => record.userID === userID);

      return UnsentAnnotations.of({
        loaded: Effect.asVoid(opened),
        records: Effect.sync(() => list),
        find: Effect.fnUntraced(function* (userID, key) {
          return yield* Effect.sync(() => recordAt(idOf(userID, key)));
        }),
        change,
        changeTyped,
        storeTyped: Effect.ignore(
          Effect.flatMap(opened, (store) => storeTyped(store)),
        ),
        notStored: Effect.fnUntraced(function* (userID, key) {
          return yield* Effect.sync(
            () => typed.get(idOf(userID, key))?.failed ?? false,
          );
        }),
        retire: Effect.fn("UnsentAnnotations.retire")(
          function* (userID, attachmentKey, replicaVersion) {
            const covered = (record: UnsentAnnotation) =>
              isCovered(record, replicaVersion);
            for (const record of ownedBy(userID))
              if (record.attachmentKey === attachmentKey && covered(record))
                yield* remove(record, covered);
          },
          Effect.catchCause((cause) =>
            Effect.logWarning("A sent annotation stays in the store", cause),
          ),
        ),
        summary: Effect.fn("UnsentAnnotations.summary")(function* (userID) {
          yield* opened;
          const own = ownedBy(userID);
          const questions = own.filter((record) => hasQuestion(record));
          const waiting = own.filter((record) => nextStep(record) !== null);
          const refused = own.filter((record) => isRefused(record));
          return {
            questions: questions.length,
            waiting: waiting.length,
            refused: refused.length,
            otherAccounts: records.size - own.length,
          };
        }),
        removeAll: Effect.fn("UnsentAnnotations.removeAll")(function* (userID) {
          yield* opened;
          for (const record of ownedBy(userID)) yield* remove(record);
        }),
        changes: Stream.fromPubSub(changes),
      });
    }).pipe(withLogCategory("annotation-repository")),
  );

export const refusalOf = ({ wish }: UnsentAnnotation) =>
  (wish.kind === "save" || wish.kind === "delete") &&
  wish.delivery.kind === "refused"
    ? wish.delivery.refusal
    : null;

export const needsDecision = (record: UnsentAnnotation) =>
  hasQuestion(record) || refusalOf(record) !== null;

const isRefused = (record: UnsentAnnotation) =>
  !hasQuestion(record) && refusalOf(record) !== null;
