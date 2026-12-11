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

import {
  KEPT_ITEMS_KEY,
  wholeKeptItemsOf,
} from "#core/attachment-file/keep.ts";
import { AttachmentStore } from "#worker/attachment-file/store.ts";

/**
 * The space that files which are not kept may use on this device, in bytes.
 * Sizes are decimal, as the plugin shows them: 1 GB is 10^9 bytes.
 */
export const SPACE_LIMITS = [1e9, 2e9, 5e9, 10e9] as const;
export type SpaceLimit = (typeof SPACE_LIMITS)[number];
export const DEFAULT_SPACE_LIMIT: SpaceLimit = 2e9;

/**
 * The limit is a device key of the vault, as the kept set is: Obsidian Sync
 * carries it to no other device, whose space differs.
 */
export const SPACE_LIMIT_KEY = "zotlit-attachment-space-limit";

const decodeLimit = Schema.decodeUnknownOption(Schema.Literals(SPACE_LIMITS));

/** The limit that a device key holds; any other value is the default. */
export function spaceLimitOf(raw: unknown): SpaceLimit {
  return Option.getOrElse(decodeLimit(raw), () => DEFAULT_SPACE_LIMIT);
}

/**
 * The kept set could not be read from its device key, or the key holds a
 * value that does not decode as a whole: no file can be shown to be not kept.
 */
export class KeptItemsUnreadable extends Schema.TaggedError<
  KeptItemsUnreadable,
  { readonly brand: unique symbol }
>()("KeptItemsUnreadable", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

/**
 * What the storage rows show. `unavailable`: the store failed.
 * `kept-unreadable`: the kept set could not be read, so nothing is removed.
 */
export type SpaceView =
  | { readonly kind: "reading" }
  | { readonly kind: "read"; readonly usage: StoreUsage }
  | { readonly kind: "unavailable"; readonly failure: StoreFailed }
  | { readonly kind: "kept-unreadable" };

export interface AttachmentSpaceShape {
  readonly limit: Effect.Effect<SpaceLimit>;
  /** Saves the limit and evicts down to it. */
  setLimit(limit: SpaceLimit): Effect.Effect<void>;
  readonly view: Effect.Effect<SpaceView>;
  readonly changes: Stream.Stream<SpaceView>;
  /** Reads the space in use into the view. */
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
  readonly clear: Effect.Effect<Eviction, StoreFailed | KeptItemsUnreadable>;
}

/** The storage of attachment files; `None` in a build with no ZotLit Cloud. */
export class AttachmentSpace extends Context.Service<
  AttachmentSpace,
  Option.Option<AttachmentSpaceShape>
>()("zotlit/attachment-file/AttachmentSpace") {}

/**
 * The storage of attachment files over the store of this vault. `open` gives
 * the attachments that a tab shows now. The kept set and the limit are read
 * from their device keys at each call, so the first eviction after a start
 * and a Keep download in flight see the kept set as the device key holds it.
 */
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

      const keptItems = device.load(KEPT_ITEMS_KEY).pipe(
        Effect.mapError((cause) =>
          KeptItemsUnreadable.make({ message: cause.message, cause }),
        ),
        Effect.flatMap((raw) =>
          Option.match(wholeKeptItemsOf(raw), {
            onNone: () =>
              Effect.fail(
                KeptItemsUnreadable.make({
                  message:
                    "The kept set does not decode as a list of item keys",
                }),
              ),
            onSome: (items) => Effect.succeed([...items]),
          }),
        ),
        Effect.tapError(() =>
          SubscriptionRef.set(view, { kind: "kept-unreadable" }),
        ),
      );
      const limit = device.load(SPACE_LIMIT_KEY).pipe(
        Effect.map((raw) => spaceLimitOf(raw)),
        Effect.orElseSucceed(() => DEFAULT_SPACE_LIMIT),
      );

      /** Shows the usage that `read` answers, or that the store failed. */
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
        const kept = yield* keptItems;
        const tabs = yield* openNow;
        return yield* shown(
          store.evict(goal, { keptItems: kept, open: tabs }),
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
          refresh: keptItems.pipe(
            Effect.flatMap((kept) =>
              shown(store.usage(kept), (usage) => usage),
            ),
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
        }),
      );
    }),
  );
