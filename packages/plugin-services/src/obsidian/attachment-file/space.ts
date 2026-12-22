import type {
  EvictionGoal,
  Eviction,
  StoreFailed,
  StoreUsage,
} from "#worker/attachment-file/store.ts";
import type { Stream } from "effect";
import {
  Context,
  Effect,
  Layer,
  Option,
  PubSub,
  Schema,
  SubscriptionRef,
} from "effect";

import { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";

import { AttachmentStore } from "#worker/attachment-file/store.ts";

export const SPACE_LIMITS = [1e9, 2e9, 5e9, 10e9] as const;
export type SpaceLimit = (typeof SPACE_LIMITS)[number];
export const DEFAULT_SPACE_LIMIT: SpaceLimit = 2e9;

export const SPACE_LIMIT_KEY = "zotlit-attachment-space-limit";

const decodeLimit = Schema.decodeUnknownOption(Schema.Literals(SPACE_LIMITS));

export function spaceLimitOf(raw: unknown): SpaceLimit {
  return Option.getOrElse(decodeLimit(raw), () => DEFAULT_SPACE_LIMIT);
}

export type SpaceView =
  | { readonly kind: "reading" }
  | { readonly kind: "read"; readonly usage: StoreUsage }
  | { readonly kind: "unavailable"; readonly failure: StoreFailed };

export interface AttachmentSpaceShape {
  readonly limit: Effect.Effect<SpaceLimit>;
  /** Saves the limit and evicts down to it. */
  setLimit(limit: SpaceLimit): Effect.Effect<void>;
  readonly view: Effect.Effect<SpaceView>;
  readonly changes: Stream.Stream<SpaceView>;
  readonly refresh: Effect.Effect<void>;
  /**
   * Removes the least recently opened files that are not kept and not in use
   * until the files that are not kept fit the limit. Run after each open; a
   * failure is logged and shows in the view.
   */
  readonly evict: Effect.Effect<void>;
  /**
   * Removes every file that is not kept and not in use, also one that belongs
   * to no attachment. It fails with no removal when the kept set cannot be
   * read.
   */
  readonly clear: Effect.Effect<Eviction, StoreFailed>;
  /**
   * Removes each file of the item that is not kept and not in use: the
   * `itemKey` that the owner records of the store name.
   */
  remove(itemKey: string): Effect.Effect<Eviction, StoreFailed>;
}

/** The storage of attachment files; `None` in a build with no ZotLit Cloud. */
export class AttachmentSpace extends Context.Service<
  AttachmentSpace,
  Option.Option<AttachmentSpaceShape>
>()("zotlit/attachment-file/AttachmentSpace") {}

export const layerAttachmentSpace = <R>(
  open: Effect.Effect<readonly string[], never, R>,
) =>
  Layer.effect(
    AttachmentSpace,
    Effect.gen(function* () {
      const store = yield* AttachmentStore;
      const device = yield* DeviceStorage;
      const context = yield* Effect.context<R>();
      const openNow = Effect.provideContext(open, context);
      const view = yield* SubscriptionRef.make<SpaceView>({ kind: "reading" });
      yield* Effect.addFinalizer(() => PubSub.shutdown(view.pubsub));

      const limit = device.load(SPACE_LIMIT_KEY).pipe(
        Effect.map((raw) => spaceLimitOf(raw)),
        Effect.orElseSucceed(() => DEFAULT_SPACE_LIMIT),
      );

      const shown = <A>(
        read: Effect.Effect<A, StoreFailed>,
        usageOf: (answer: A) => StoreUsage,
      ) =>
        read.pipe(
          Effect.tap((answer) =>
            SubscriptionRef.set(view, { kind: "read", usage: usageOf(answer) }),
          ),
          Effect.tapError((failure) =>
            SubscriptionRef.set(view, { kind: "unavailable", failure }),
          ),
        );

      const evictTo = Effect.fnUntraced(function* (goal: EvictionGoal) {
        const tabs = yield* openNow;
        return yield* shown(
          store.evict(goal, { open: tabs }),
          (eviction) => eviction.usage,
        );
      });

      const evict = Effect.flatMap(limit, (bytes) =>
        evictTo({ kind: "fit", limit: bytes }),
      ).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Files that are not kept were not evicted").pipe(
            Effect.annotateLogs({ error }),
            withLogCategory("attachment-space"),
          ),
        ),
        Effect.withSpan("AttachmentSpace.evict"),
      );

      return AttachmentSpace.of(
        Option.some({
          limit: limit.pipe(Effect.withSpan("AttachmentSpace.limit")),
          setLimit: Effect.fn("AttachmentSpace.setLimit")(function* (
            next: SpaceLimit,
          ) {
            yield* device
              .save(SPACE_LIMIT_KEY, next)
              .pipe(
                Effect.catch((error) =>
                  Effect.logWarning("The space limit was not saved").pipe(
                    Effect.annotateLogs({ error }),
                    withLogCategory("attachment-space"),
                  ),
                ),
              );
            yield* evict;
          }),
          view: SubscriptionRef.get(view).pipe(
            Effect.withSpan("AttachmentSpace.view"),
          ),
          changes: SubscriptionRef.changes(view),
          refresh: shown(store.usage, (usage) => usage).pipe(
            Effect.asVoid,
            Effect.catch((error) =>
              Effect.logWarning("The space in use was not read").pipe(
                Effect.annotateLogs({ error }),
                withLogCategory("attachment-space"),
              ),
            ),
            Effect.withSpan("AttachmentSpace.refresh"),
          ),
          evict,
          clear: evictTo({ kind: "clear" }).pipe(
            Effect.withSpan("AttachmentSpace.clear"),
          ),
          remove: (itemKey) =>
            evictTo({ kind: "item", itemKey }).pipe(
              Effect.withSpan("AttachmentSpace.remove"),
            ),
        }),
      );
    }),
  );
