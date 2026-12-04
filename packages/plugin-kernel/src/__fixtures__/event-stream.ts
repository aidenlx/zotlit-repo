import { Effect, Queue, Stream } from "effect";
import type { Cause, Fiber } from "effect";

export function testEvent<A>() {
  const queues = new Set<Queue.Queue<A, Cause.Done>>();
  const fibers = new Set<Fiber.Fiber<unknown, unknown>>();
  const waiters = new Set<{
    readonly ready: (count: number) => boolean;
    readonly resolve: () => void;
  }>();
  const settle = () => {
    for (const waiter of waiters)
      if (waiter.ready(queues.size)) {
        waiters.delete(waiter);
        waiter.resolve();
      }
  };
  const whenSubscribers = (ready: (count: number) => boolean) =>
    ready(queues.size)
      ? Promise.resolve()
      : new Promise<void>((resolve) => waiters.add({ ready, resolve }));
  return {
    get subscribers() {
      return queues.size;
    },
    whenSubscribers,
    awaitSubscribers: (ready: (count: number) => boolean) =>
      Effect.promise(() => whenSubscribers(ready)),
    stream: Stream.unwrap(
      Effect.map(
        Effect.acquireRelease(
          Effect.gen(function* () {
            const queue = yield* Queue.unbounded<A, Cause.Done>();
            const fiber = yield* Effect.withFiberSucceed((fiber) => fiber);
            queues.add(queue);
            fibers.add(fiber);
            settle();
            return { queue, fiber };
          }),
          ({ queue, fiber }) =>
            Effect.sync(() => {
              queues.delete(queue);
              fibers.delete(fiber);
              Queue.endUnsafe(queue);
              settle();
            }),
        ),
        ({ queue }) => Stream.fromQueue(queue),
      ),
    ),
    emit(value: A): void {
      for (const queue of queues) Queue.offerUnsafe(queue, value);
      for (const fiber of fibers) fiber.currentDispatcher.flush();
    },
  };
}

type EventsShape<Events> = {
  [K in keyof Events]: (...args: never[]) => unknown;
};
type EventValue<F extends (...args: never[]) => unknown> =
  Parameters<F> extends []
    ? void
    : Parameters<F> extends [infer A]
      ? A
      : Parameters<F>;

export function testEvents<Events extends EventsShape<Events>>(
  names: readonly (keyof Events)[],
) {
  const sources = new Map<
    keyof Events,
    ReturnType<typeof testEvent<unknown>>
  >();
  const streams = Object.fromEntries(
    names.map((name) => {
      const source = testEvent<unknown>();
      sources.set(name, source);
      return [name, source.stream];
    }),
  ) as { readonly [K in keyof Events]: Stream.Stream<EventValue<Events[K]>> };
  return {
    streams,
    subscribers(name: keyof Events) {
      return sources.get(name)?.subscribers ?? 0;
    },
    whenSubscribers(name: keyof Events, ready: (count: number) => boolean) {
      return sources.get(name)!.whenSubscribers(ready);
    },
    awaitSubscribers(name: keyof Events, ready: (count: number) => boolean) {
      return sources.get(name)!.awaitSubscribers(ready);
    },
    emit<K extends keyof Events>(name: K, ...args: Parameters<Events[K]>) {
      sources.get(name)!.emit(args.length > 1 ? args : args[0]);
    },
  };
}
