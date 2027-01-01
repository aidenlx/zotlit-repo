import type { ExcerptImage } from "#core/excerpt-image/format.ts";
import type { ExcerptRequest } from "#obsidian/excerpt-image/contract.ts";
import type { AvailableExcerpt } from "#obsidian/excerpt-image/service.ts";
import type {
  ReaderStatus,
  ReaderStatusAction,
} from "#obsidian/reader-connection/status.ts";
import type { QueryKey } from "@tanstack/query-core";
import { hashKey } from "@tanstack/query-core";
import {
  Context,
  Effect,
  Fiber,
  FiberSet,
  Layer,
  Ref,
  Schema,
  Stream,
} from "effect";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";
import { QueryClients } from "@zotlit/plugin-services/core/query-client/service.ts";

import {
  excerptAnnotationIdentity,
  excerptAnnotationRecord,
} from "#obsidian/excerpt-image/contract.ts";
import { ExcerptImageService } from "#obsidian/excerpt-image/service.ts";
import { supersedes } from "#obsidian/excerpt-image/service.ts";
import {
  readerStatusChanges,
  runReaderAction,
} from "#obsidian/reader-connection/status.ts";

export const EXCERPT_DISPLAY = "excerpt-image-display";

export function excerptDisplayKey(request: ExcerptRequest): QueryKey {
  return [EXCERPT_DISPLAY, ...excerptAnnotationIdentity(request)];
}

export interface ExcerptImageDisplay {
  readonly image: ExcerptImage | null;
  readonly current: boolean;
  readonly status: "reading" | "failed" | "cleared" | "settled" | "absent";
  readonly missingReader: Exclude<ReaderStatus, "connected"> | null;
}

export interface ExcerptDisplayDemand {
  readonly demand: (request: ExcerptRequest | null) => void;
  readonly release: () => void;
  readonly subscribe: (onChange: () => void) => () => void;
  readonly snapshot: () => ExcerptImageDisplay;
  readonly runReaderAction: (action: ReaderStatusAction) => void;
}

interface Slot {
  readonly hash: string;
  readonly key: QueryKey;
  readonly state: Ref.Ref<SlotState>;
}

type SlotRead =
  | {
      readonly kind: "running";
      readonly excerpt: string;
      readonly fiber: Fiber.Fiber<void>;
    }
  | { readonly kind: "ended" }
  | { readonly kind: "cleared" };

const ENDED: SlotRead = { kind: "ended" };
const CLEARED: SlotRead = { kind: "cleared" };

const withoutImage = {
  running: "reading",
  ended: "failed",
  cleared: "cleared",
} as const satisfies Record<SlotRead["kind"], ExcerptImageDisplay["status"]>;

interface SlotState {
  readonly latest: ExcerptRequest;
  readonly read: SlotRead;
  readonly cards: ReadonlySet<Card>;
}

interface CardState {
  readonly slot: Slot | null;
  readonly demand: ExcerptRequest | null;
  readonly stated: boolean;
  readonly held: ExcerptImageDisplay | null;
  readonly listeners: ReadonlySet<() => void>;
}
type Card = Ref.Ref<CardState>;

export class ExcerptUnavailable extends Schema.TaggedError<
  ExcerptUnavailable,
  { readonly brand: unique symbol }
>()("ExcerptUnavailable", { annotationKey: Schema.String }) {
  override get message() {
    return `No excerpt image is available for ${this.annotationKey}`;
  }
}

export class ExcerptDisplays extends Context.Service<
  ExcerptDisplays,
  {
    readonly open: Effect.Effect<ExcerptDisplayDemand>;
    readonly clear: Effect.Effect<void>;
    readonly refresh: Effect.Effect<void>;
    revalidate(request: ExcerptRequest): Effect.Effect<void>;
    readonly settled: Effect.Effect<void>;
  }
>()("zotlit/excerpt-image/ExcerptDisplays") {}

export const layerExcerptDisplays = Layer.effect(
  ExcerptDisplays,
  Effect.gen(function* () {
    const images = yield* ExcerptImageService;
    const queries = yield* QueryClients;
    const app = yield* ObsidianApp;
    const jobs = yield* FiberSet.make<void, never>();
    const bridge = yield* scopedBridge;
    const slots = yield* Ref.make<ReadonlyMap<string, Slot>>(new Map());
    const refreshes = yield* Ref.make<ReadonlyMap<string, Fiber.Fiber<void>>>(
      new Map(),
    );
    const reader = yield* Ref.make<ReaderStatus>("connected");

    const peek = (slot: Slot) => queries.peek<AvailableExcerpt>(slot.key);
    const snapshot = Effect.fnUntraced(function* (
      card: CardState,
    ): Effect.fn.Return<ExcerptImageDisplay> {
      const status = yield* Ref.get(reader);
      const missingReader = status === "connected" ? null : status;
      const slot = card.slot;
      if (!slot || !card.demand)
        return {
          image: null,
          current: false,
          status: card.stated ? "absent" : "reading",
          missingReader,
        };
      const held = yield* peek(slot);
      if (!held) {
        const { kind } = (yield* Ref.get(slot.state)).read;
        return {
          image: null,
          current: false,
          status: withoutImage[kind],
          missingReader: kind === "cleared" ? null : missingReader,
        };
      }
      return {
        missingReader,
        image: held.value,
        current: held.value.identity.key === images.key(card.demand),
        status:
          held.status === "revalidating"
            ? "reading"
            : held.status === "failed"
              ? "failed"
              : "settled",
      };
    });
    const current = Effect.fnUntraced(function* (card: Card) {
      const state = yield* Ref.get(card);
      if (state.held) return state.held;
      const held = yield* snapshot(state);
      yield* Ref.update(card, (value) => ({ ...value, held }));
      return held;
    });
    const publish = Effect.fnUntraced(function* (card: Card) {
      const listeners = yield* Ref.modify(card, (state) => [
        state.listeners,
        { ...state, held: null },
      ]);
      for (const listener of listeners) listener();
    });
    const notify = Effect.fnUntraced(function* (slot: Slot) {
      for (const card of (yield* Ref.get(slot.state)).cards)
        yield* publish(card);
    });
    const drop = Effect.fnUntraced(function* (slot: Slot) {
      const reading = yield* Ref.modify(slot.state, (state) => [
        state.read,
        { ...state, read: CLEARED },
      ]);
      queries.client.removeQueries({ queryKey: slot.key });
      if (reading.kind === "running") yield* Fiber.interrupt(reading.fiber);
    });
    const leave = Effect.fnUntraced(function* (card: Card) {
      const slot = (yield* Ref.get(card)).slot;
      if (!slot) return;
      yield* Ref.update(card, (state) => ({ ...state, slot: null }));
      const remaining = yield* Ref.modify(slot.state, (state) => {
        const cards = new Set(state.cards);
        cards.delete(card);
        return [cards.size, { ...state, cards }];
      });
      if (remaining > 0) return;
      yield* Ref.update(slots, (held) => {
        const next = new Map(held);
        next.delete(slot.hash);
        return next;
      });
      yield* drop(slot);
    });
    const seed = Effect.fnUntraced(function* (slot: Slot) {
      if ((yield* peek(slot)) !== null) return;
      const stored = yield* images.stored((yield* Ref.get(slot.state)).latest);
      if (
        !stored ||
        (yield* Ref.get(slots)).get(slot.hash) !== slot ||
        (yield* peek(slot)) !== null
      )
        return;
      queries.client.setQueryData<AvailableExcerpt>(slot.key, stored);
      yield* notify(slot);
    });
    const resolve = Effect.fnUntraced(function* (request: ExcerptRequest) {
      const outcome = yield* images.resolve(request);
      if (outcome.kind === "unavailable") {
        yield* Effect.logDebug("Excerpt display has no image").pipe(
          Effect.annotateLogs({ annotationKey: request.annotation.key }),
        );
        return yield* ExcerptUnavailable.make({
          annotationKey: request.annotation.key,
        });
      }
      return outcome;
    });
    const start = Effect.fnUntraced(function* (slot: Slot) {
      const previous = yield* Ref.modify(slot.state, (state) => [
        state,
        { ...state, read: ENDED },
      ]);
      const request = previous.latest;
      const excerpt = images.key(request);
      yield* queries.invalidate(slot.key);
      if (previous.read.kind === "running")
        yield* Fiber.interrupt(previous.read.fiber);

      const work: Effect.Effect<void> = Effect.all(
        [
          seed(slot),
          queries.read<AvailableExcerpt>(slot.key, ({ signal }) =>
            bridge.runPromise(resolve(request), { signal }),
          ),
        ],
        { concurrency: "unbounded", discard: true },
      ).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            const finished = yield* Ref.modify(slot.state, (state) =>
              state.read === reading
                ? [true, { ...state, read: ENDED }]
                : [false, state],
            );
            if (finished) yield* notify(slot);
          }),
        ),
      );
      const fiber = yield* FiberSet.run(jobs, work);
      const reading: SlotRead = { kind: "running", excerpt, fiber };
      yield* Ref.update(slot.state, (state) => ({ ...state, read: reading }));
    });
    const read = Effect.fnUntraced(function* (slot: Slot) {
      const state = yield* Ref.get(slot.state);
      const wanted = images.key(state.latest);
      const running = state.read.kind === "running" ? state.read.excerpt : null;
      if (running === wanted) return;
      if (
        running === null &&
        (yield* peek(slot))?.value.identity.key === wanted
      )
        return;
      yield* start(slot);
    });
    const holdsReaderImage = Effect.fnUntraced(function* (slot: Slot) {
      const held = (yield* peek(slot))?.value;
      const { latest } = yield* Ref.get(slot.state);
      return (
        held?.identity.key === images.key(latest) &&
        held.provenance !== "zotero"
      );
    });
    const advance = (slot: Slot, request: ExcerptRequest) =>
      Ref.update(slot.state, (state) =>
        supersedes(request.annotation.version, state.latest.annotation.version)
          ? { ...state, latest: request }
          : state,
      );
    const demand = Effect.fnUntraced(function* (
      card: Card,
      request: ExcerptRequest | null,
    ) {
      const key = request ? excerptDisplayKey(request) : null;
      const hash = key ? hashKey(key) : null;
      const previous = (yield* Ref.get(card)).slot;
      if (previous && previous.hash !== hash) yield* leave(card);
      yield* Ref.update(card, (state) => ({
        ...state,
        demand: request,
        stated: true,
      }));
      if (request && key && hash) {
        let slot = (yield* Ref.get(slots)).get(hash);
        if (slot) {
          yield* advance(slot, request);
        } else {
          slot = {
            hash,
            key,
            state: yield* Ref.make<SlotState>({
              latest: request,
              read: ENDED,
              cards: new Set(),
            }),
          };
          const opened = slot;
          yield* Ref.update(slots, (held) => new Map(held).set(hash, opened));
        }
        yield* Ref.update(slot.state, (state) => ({
          ...state,
          cards: new Set(state.cards).add(card),
        }));
        const joined = slot;
        yield* Ref.update(card, (state) => ({ ...state, slot: joined }));
        yield* read(slot);
        yield* notify(slot);
        return;
      }
      yield* publish(card);
    });
    const replaceStored = Effect.fnUntraced(function* (
      request: ExcerptRequest,
    ) {
      const annotation = excerptAnnotationRecord(request);
      const previous = (yield* Ref.get(refreshes)).get(annotation);
      if (previous) yield* Fiber.interrupt(previous);
      const work: Effect.Effect<void> = Effect.gen(function* () {
        const stored = yield* images.stored(request);
        if (!stored || stored.identity.key === images.key(request)) return;
        yield* images.resolve(request);
      }).pipe(
        Effect.catch((error) =>
          Effect.logDebug("Stored excerpt replacement failed").pipe(
            Effect.annotateLogs({
              annotationKey: request.annotation.key,
              error,
            }),
          ),
        ),
        Effect.ensuring(
          Ref.update(refreshes, (held) => {
            if (held.get(annotation) !== fiber) return held;
            const next = new Map(held);
            next.delete(annotation);
            return next;
          }),
        ),
      );
      const fiber = yield* FiberSet.run(jobs, work, {
        startImmediately: false,
      });
      yield* Ref.update(refreshes, (held) =>
        new Map(held).set(annotation, fiber),
      );
    });
    const clear = Effect.gen(function* () {
      for (const slot of (yield* Ref.get(slots)).values()) {
        yield* drop(slot);
        yield* notify(slot);
      }
      yield* Fiber.interruptAll((yield* Ref.get(refreshes)).values());
      yield* Ref.set(refreshes, new Map());
    }).pipe(Effect.withSpan("ExcerptDisplays.clear"));
    yield* Effect.acquireRelease(
      queries.watch([EXCERPT_DISPLAY], {
        settled: (key) =>
          bridge.runSync(
            Effect.gen(function* () {
              const slot = (yield* Ref.get(slots)).get(hashKey(key));
              if (slot) yield* notify(slot);
            }),
          ),
      }),
      (unsubscribe) => Effect.sync(unsubscribe),
    );
    yield* Effect.addFinalizer(() => clear);
    yield* forkEach(Stream.unwrap(readerStatusChanges), (status) =>
      Effect.gen(function* () {
        yield* Ref.set(reader, status);
        for (const slot of (yield* Ref.get(slots)).values()) {
          const { kind } = (yield* Ref.get(slot.state)).read;
          if (
            kind === "cleared" ||
            (status === "connected" && !(yield* holdsReaderImage(slot)))
          )
            yield* start(slot);
          yield* notify(slot);
        }
      }),
    );
    return ExcerptDisplays.of({
      open: Effect.gen(function* (): Effect.fn.Return<ExcerptDisplayDemand> {
        const card = yield* Ref.make<CardState>({
          slot: null,
          demand: null,
          stated: false,
          held: null,
          listeners: new Set(),
        });
        return {
          demand: (request) => bridge.runAndForget(demand(card, request)),
          release: () =>
            bridge.runAndForget(
              Effect.gen(function* () {
                yield* leave(card);
                yield* Ref.update(card, (state) => ({
                  ...state,
                  demand: null,
                  stated: false,
                }));
                yield* publish(card);
              }),
            ),
          subscribe: (onChange) => {
            bridge.runSync(
              Ref.update(card, (state) => ({
                ...state,
                listeners: new Set(state.listeners).add(onChange),
              })),
            );
            return () =>
              bridge.runSync(
                Ref.update(card, (state) => {
                  const listeners = new Set(state.listeners);
                  listeners.delete(onChange);
                  return { ...state, listeners };
                }),
              );
          },
          snapshot: () => bridge.runSync(current(card)),
          runReaderAction: (action) =>
            bridge.runAndForget(runReaderAction(app, action)),
        };
      }).pipe(Effect.withSpan("ExcerptDisplays.open")),
      clear,
      settled: FiberSet.awaitEmpty(jobs),
      refresh: Effect.gen(function* () {
        for (const slot of (yield* Ref.get(slots)).values()) {
          yield* start(slot);
          yield* notify(slot);
        }
      }).pipe(Effect.withSpan("ExcerptDisplays.refresh")),
      revalidate: Effect.fn("ExcerptDisplays.revalidate")(function* (request) {
        const slot = (yield* Ref.get(slots)).get(
          hashKey(excerptDisplayKey(request)),
        );
        if (!slot) return yield* replaceStored(request);
        yield* advance(slot, request);
        yield* read(slot);
        yield* notify(slot);
      }),
    });
  }).pipe(withLogCategory("excerpt-image")),
);

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    ExcerptDisplays: ExcerptDisplays;
  }
}
