import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import type { UnsentStore } from "#core/unsent-annotation/store.ts";
import {
  Context,
  Effect,
  Fiber,
  Layer,
  PubSub,
  Schema,
  Semaphore,
  Stream,
} from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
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
}

export interface UnsentTarget {
  readonly userID: number;
  readonly key: string;
  /** The version of the library that the replica shows. */
  readonly replicaVersion: number;
}

/** The one owner of the store: each change is on the disk before it shows. */
export class UnsentAnnotations extends Context.Service<
  UnsentAnnotations,
  {
    readonly loaded: Effect.Effect<void, UnsentStoreFailed>;
    /** Empty until `loaded`, and the same array until a record changes. */
    readonly records: Effect.Effect<readonly UnsentAnnotation[]>;
    find(userID: number, key: string): Effect.Effect<UnsentAnnotation | null>;
    /** `event` gives `null` when nothing changes. */
    change(
      target: UnsentTarget,
      event: (record: UnsentAnnotation | null) => UnsentAnnotation | null,
    ): Effect.Effect<void, UnsentStoreFailed>;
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

const idOf = (userID: number, key: string) => `${userID}/${key}`;

export const layerUnsentAnnotations = (
  openStore: () => Promise<UnsentStore>,
): Layer.Layer<UnsentAnnotations> =>
  Layer.effect(
    UnsentAnnotations,
    Effect.gen(function* () {
      const records = new Map<string, UnsentAnnotation>();
      let list: readonly UnsentAnnotation[] = [];
      const changes = yield* PubSub.unbounded<UnsentChange>();
      yield* Effect.addFinalizer(() => PubSub.shutdown(changes));
      const oneAtATime = yield* Semaphore.make(1);

      const opening = yield* Effect.gen(function* () {
        const store = yield* Effect.acquireDisposable(storing(openStore));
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

      const replace = Effect.fnUntraced(function* (
        store: UnsentStore,
        {
          before,
          next,
        }: { before: UnsentAnnotation | null; next: UnsentAnnotation },
        replicaVersion: number,
      ) {
        const { userID, key } = next;
        const finished = isCovered(next, replicaVersion);
        if (!finished) yield* storing(() => store.put(next));
        else if (before) yield* storing(() => store.remove(userID, key));
        if (finished) records.delete(idOf(userID, key));
        else records.set(idOf(userID, key), next);
        list = [...records.values()];
        if (finished && !before) return;
        yield* PubSub.publish(changes, {
          before,
          after: finished ? null : next,
        });
      });

      const change: UnsentAnnotations["Service"]["change"] = Effect.fn(
        "UnsentAnnotations.change",
      )(function* ({ userID, key, replicaVersion }, event) {
        const store = yield* opened;
        yield* Effect.suspend(() => {
          const before = records.get(idOf(userID, key)) ?? null;
          const next = event(before);
          return next === null || next === before
            ? Effect.void
            : replace(store, { before, next }, replicaVersion);
        }).pipe(oneAtATime.withPermits(1), Effect.uninterruptible);
      });

      const remove = (
        { userID, key }: UnsentAnnotation,
        ends: (record: UnsentAnnotation) => boolean = () => true,
      ) =>
        Effect.gen(function* () {
          const store = yield* opened;
          const id = idOf(userID, key);
          const before = records.get(id);
          if (!before || !ends(before)) return;
          yield* storing(() => store.remove(userID, key));
          records.delete(id);
          list = [...records.values()];
          yield* PubSub.publish(changes, { before, after: null });
        }).pipe(oneAtATime.withPermits(1), Effect.uninterruptible);

      const ownedBy = (userID: number | null) =>
        list.filter((record) => record.userID === userID);

      return UnsentAnnotations.of({
        loaded: Effect.asVoid(opened),
        records: Effect.sync(() => list),
        find: Effect.fnUntraced(function* (userID, key) {
          return yield* Effect.sync(
            () => records.get(idOf(userID, key)) ?? null,
          );
        }),
        change,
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
