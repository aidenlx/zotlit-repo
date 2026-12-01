import { expect, it } from "@effect/vitest";
import { Effect, Fiber, PubSub, Queue, Stream } from "effect";

import type { FocusWindow, WindowChange } from "./focus.ts";
import { windowFocus } from "./focus.ts";

class FakeWindow extends EventTarget implements FocusWindow {
  focused = false;
  readonly document = { hasFocus: () => this.focused };
  focus() {
    this.focused = true;
    this.dispatchEvent(new Event("focus"));
  }
  blur() {
    this.focused = false;
    this.dispatchEvent(new Event("blur"));
  }
}

it.effect("counts a focused popout window of the app as focus", () =>
  Effect.gen(function* () {
    const main = new FakeWindow();
    main.focused = true;
    const popout = new FakeWindow();
    const changes = yield* PubSub.unbounded<WindowChange>();
    const seen = yield* Queue.unbounded<boolean>();
    const fiber = yield* Stream.runForEach(
      windowFocus(Stream.fromPubSub(changes), Effect.succeed([main]), main),
      (on) => Queue.offer(seen, on),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    const item = yield* Queue.take(seen);
    expect(item).toBe(true);
    main.blur();
    const item2 = yield* Queue.take(seen);
    expect(item2).toBe(false);
    popout.focused = true;
    yield* PubSub.publish(changes, { _tag: "window-open", window: popout });
    const item3 = yield* Queue.take(seen);
    expect(item3).toBe(true);
    popout.blur();
    const item4 = yield* Queue.take(seen);
    expect(item4).toBe(false);
    popout.focus();
    const item5 = yield* Queue.take(seen);
    expect(item5).toBe(true);
    yield* PubSub.publish(changes, { _tag: "window-close", window: popout });
    const item6 = yield* Queue.take(seen);
    expect(item6).toBe(false);
    yield* Fiber.interrupt(fiber);
  }),
);

it.effect("counts a popout window that was open before the subscription", () =>
  Effect.gen(function* () {
    const main = new FakeWindow();
    const popout = new FakeWindow();
    const seen = yield* Queue.unbounded<boolean>();
    const fiber = yield* Stream.runForEach(
      windowFocus(Stream.never, Effect.succeed([main, popout]), main),
      (on) => Queue.offer(seen, on),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    const item = yield* Queue.take(seen);
    expect(item).toBe(false);
    popout.focus();
    const item2 = yield* Queue.take(seen);
    expect(item2).toBe(true);
    yield* Fiber.interrupt(fiber);
  }),
);
