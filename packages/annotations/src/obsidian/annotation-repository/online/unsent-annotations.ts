import type {
  Target,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";
import type { UnsentStore } from "#core/unsent-annotation/store.ts";
import {
  Clock,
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

import { tagUnit } from "./units.ts";

import { edited, withTagTyping } from "#core/unsent-annotation/gestures.ts";
import {
  isCovered,
  READY,
  shownFields,
  sinceKept,
  valueOf,
} from "#core/unsent-annotation/model.ts";
import { storedForm } from "#core/unsent-annotation/stored-form.ts";
import { MANUAL_TAG_TYPE } from "#obsidian/annotation-repository/write.ts";

export class UnsentStoreFailed extends Schema.TaggedError<
  UnsentStoreFailed,
  { readonly brand: unique symbol }
>()("UnsentStoreFailed", { cause: Schema.Defect() }) {}

export interface UnsentChange {
  readonly before: UnsentAnnotation | null;
  /** `null`: the replica shows it, or the user removed it. */
  readonly after: UnsentAnnotation | null;
  readonly typing?: true;
}

type UnsentEvent = (record: UnsentAnnotation | null) => UnsentAnnotation | null;

export interface UnsentPlace {
  readonly target: Target;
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
    /** Fails when the store does not open: a number is then unknown, not 0. */
    readonly loaded: Effect.Effect<void, UnsentStoreFailed>;
    /**
     * Empty until `loaded`, and the same array until a record changes. It has no
     * unfinished annotation: only the disk gets that one.
     */
    readonly records: Effect.Effect<readonly UnsentAnnotation[]>;
    find(target: Target, key: string): Effect.Effect<UnsentAnnotation | null>;
    readonly formerKeys: ReadonlyMap<string, readonly string[]>;
    /**
     * Gives the change of the last run of `event`, or `null` when that run gave
     * `null`. `event` runs again when typed words came in during the write. A
     * record under another key replaces this one, which stays as a delete until
     * the replica shows it.
     */
    change(
      place: UnsentPlace,
      event: UnsentEvent,
    ): Effect.Effect<UnsentChange | null, UnsentStoreFailed>;
    /**
     * A change that is `unfinished` keeps a new annotation unfinished until a
     * change without it, or until the app starts again.
     */
    changeTyped(
      place: UnsentPlace,
      event: UnsentEvent,
      options?: { readonly unfinished: boolean },
    ): Effect.Effect<UnsentChange | null, UnsentStoreFailed>;
    readonly storeTyped: Effect.Effect<void>;
    notStored(target: Target | null, key: string): Effect.Effect<boolean>;
    /** Removes the records that the replica shows at `replicaVersion`. */
    retire(
      target: Target,
      attachmentKey: string,
      replicaVersion: number,
    ): Effect.Effect<void>;
    removeAll(target: Target): Effect.Effect<void, UnsentStoreFailed>;
    readonly changes: Stream.Stream<UnsentChange>;
  }
>()("zotlit/annotation-repository/UnsentAnnotations") {}

const storing = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => UnsentStoreFailed.make({ cause }),
  });

const idOf = (target: Target | null, key: string) => `${target}/${key}`;

export const givenUp = (record: UnsentAnnotation): UnsentAnnotation => ({
  ...record,
  wish: { kind: "absent" },
  delivery: READY,
});

function leftoverTypingAsTag(record: UnsentAnnotation): UnsentAnnotation {
  const name = storedForm(record.target, "tag", record.tagTyping ?? "");
  const ended = withTagTyping(record, "");
  const beside = { row: null, turnedDown: false };
  const shown = shownFields(ended, beside);
  if (!name || !shown) return ended;
  const unit = tagUnit(name);
  const from = valueOf(shown, unit);
  const to = from ?? String(MANUAL_TAG_TYPE);
  return edited(ended, { unit, from, to }, beside) ?? ended;
}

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
      const unfinished = new Set<string>();
      let list: readonly UnsentAnnotation[] = [];
      const formerKeys = new Map<string, readonly string[]>();
      const changes = yield* PubSub.unbounded<UnsentChange>();
      yield* Effect.addFinalizer(() => PubSub.shutdown(changes));
      const oneAtATime = yield* Semaphore.make(1);
      const typed = new Map<
        string,
        Pick<UnsentPlace, "target" | "key"> &
          Pick<UnsentChange, "before"> & { failed: boolean }
      >();
      const timer = yield* FiberHandle.make();

      const recordAt = (id: string) => records.get(id) ?? null;
      const changeOf = (
        { target, key, replicaVersion }: UnsentPlace,
        event: UnsentEvent,
        now: number,
      ): UnsentChange | null => {
        const before = recordAt(idOf(target, key));
        const next = event(before);
        if (next === null) return null;
        if (next === before) return { before, after: before };
        const after = isCovered(next, replicaVersion)
          ? null
          : sinceKept(next, before, now);
        return { before, after };
      };
      const write = (
        store: UnsentStore,
        { target, key }: Pick<UnsentPlace, "target" | "key">,
        record: UnsentAnnotation | null,
      ) =>
        storing(() => (record ? store.put(record) : store.remove(target, key)));
      const show = (id: string, after: UnsentAnnotation | null) => {
        if (after) records.set(id, after);
        else records.delete(id);
        list = [...records].flatMap(([shown, record]) =>
          unfinished.has(shown) ? [] : [record],
        );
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
          if (!unfinished.has(id))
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
        const now = yield* Clock.currentTimeMillis;
        for (const record of yield* storing(() => store.all()))
          records.set(
            idOf(record.target, record.key),
            record.tagTyping === undefined
              ? record
              : sinceKept(leftoverTypingAsTag(record), record, now),
          );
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
      )(function* (place, event) {
        const store = yield* opened;
        const id = idOf(place.target, place.key);
        return yield* Effect.gen(function* () {
          for (let written = false; ; written = true) {
            const now = yield* Clock.currentTimeMillis;
            const made = changeOf(place, event, now);
            if (!made || made.after === made.before) {
              if (written) yield* writeTyped(store);
              return made;
            }
            const { after } = made;
            const left =
              made.before && after && after.key !== place.key
                ? sinceKept(givenUp(made.before), made.before, now)
                : null;
            yield* left && after
              ? storing(() => store.put(after, left))
              : write(store, place, after);
            if (recordAt(id) !== made.before) continue;
            const { before } = typed.get(id) ?? made;
            typed.delete(id);
            if (left && after) {
              const former = formerKeys.get(place.key) ?? [];
              formerKeys.set(after.key, [...former, place.key]);
              show(idOf(place.target, after.key), after);
            }
            show(id, left ?? after);
            yield* announce({ before, after: made.after });
            return made;
          }
        }).pipe(oneAtATime.withPermits(1), Effect.uninterruptible);
      });

      const changeTyped: UnsentAnnotations["Service"]["changeTyped"] =
        Effect.fnUntraced(function* (place, event, options) {
          const store = yield* opened;
          const { target, key } = place;
          const id = idOf(target, key);
          const now = yield* Clock.currentTimeMillis;
          const made = changeOf(place, event, now);
          if (!made || made.after === made.before) return made;
          const { before } = typed.get(id) ?? made;
          typed.set(id, { target, key, before, failed: false });
          if (options?.unfinished) unfinished.add(id);
          else unfinished.delete(id);
          show(id, made.after);
          if (!options?.unfinished) yield* announce({ ...made, typing: true });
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

      const ownedBy = (target: Target) =>
        [...records.values()].filter((record) => record.target === target);

      return UnsentAnnotations.of({
        loaded: Effect.asVoid(opened),
        records: Effect.sync(() => list),
        find: Effect.fnUntraced(function* (target, key) {
          return yield* Effect.sync(() => recordAt(idOf(target, key)));
        }),
        formerKeys,
        change,
        changeTyped,
        storeTyped: Effect.ignore(
          Effect.flatMap(opened, (store) => storeTyped(store)),
        ),
        notStored: Effect.fnUntraced(function* (target, key) {
          return yield* Effect.sync(
            () => typed.get(idOf(target, key))?.failed ?? false,
          );
        }),
        retire: Effect.fn("UnsentAnnotations.retire")(
          function* (target, attachmentKey, replicaVersion) {
            const covered = (record: UnsentAnnotation) =>
              isCovered(record, replicaVersion);
            for (const record of ownedBy(target))
              if (record.attachmentKey === attachmentKey && covered(record))
                yield* remove(record, covered);
          },
          Effect.catchCause((cause) =>
            Effect.logWarning("A sent annotation stays in the store", cause),
          ),
        ),
        removeAll: Effect.fn("UnsentAnnotations.removeAll")(function* (target) {
          yield* opened;
          for (const record of ownedBy(target)) yield* remove(record);
        }),
        changes: Stream.fromPubSub(changes),
      });
    }).pipe(withLogCategory("annotation-repository")),
  );
