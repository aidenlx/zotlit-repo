import { expect, it } from "@effect/vitest";
import { Effect, Fiber, PubSub, Queue, Stream } from "effect";

import type { FocusWindow, WindowChange } from "./focus.ts";
import { windowFocus, windowInput } from "./focus.ts";

class FakeWindow extends EventTarget implements FocusWindow {
  focused = false;
  readonly document = {
    hasFocus: () => this.focused,
    visibilityState: "visible" as DocumentVisibilityState,
  };
  focus() {
    this.focused = true;
    this.dispatchEvent(new Event("focus"));
  }
  blur() {
    this.focused = false;
    this.dispatchEvent(new Event("blur"));
  }
  show(state: DocumentVisibilityState) {
    this.document.visibilityState = state;
    this.dispatchEvent(new Event("visibilitychange"));
  }
  input(type: string, at: number) {
    const event = new Event(type);
    Object.defineProperty(event, "timeStamp", { value: at });
    this.dispatchEvent(event);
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
      windowFocus(Stream.fromPubSub(changes), Effect.succeed([main]), {
        main,
        active: () => main,
      }),
      (on) => Queue.offer(seen, on),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    const item = yield* Queue.take(seen);
    expect(item).toBe(true);
    main.blur();
    const afterMainBlur = yield* Queue.take(seen);
    expect(afterMainBlur).toBe(false);
    popout.focused = true;
    yield* PubSub.publish(changes, { _tag: "window-open", window: popout });
    const afterPopoutOpen = yield* Queue.take(seen);
    expect(afterPopoutOpen).toBe(true);
    popout.blur();
    const afterPopoutBlur = yield* Queue.take(seen);
    expect(afterPopoutBlur).toBe(false);
    popout.focus();
    const afterPopoutFocus = yield* Queue.take(seen);
    expect(afterPopoutFocus).toBe(true);
    yield* PubSub.publish(changes, { _tag: "window-close", window: popout });
    const afterPopoutClose = yield* Queue.take(seen);
    expect(afterPopoutClose).toBe(false);
    yield* Fiber.interrupt(fiber);
  }),
);

it.effect(
  "counts the app as away while another app covers it on Android, where the document keeps the focus and the visibility changes before or after the focus events",
  () =>
    Effect.gen(function* () {
      const main = new FakeWindow();
      main.focused = true;
      const seen = yield* Queue.unbounded<boolean>();
      yield* Stream.runForEach(
        windowFocus(Stream.never, Effect.succeed([main]), {
          main,
          active: () => main,
        }),
        (on) => Queue.offer(seen, on),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      const start = yield* Queue.take(seen);
      main.dispatchEvent(new Event("blur"));
      main.show("hidden");
      const covered = yield* Queue.take(seen);
      main.dispatchEvent(new Event("focus"));
      main.show("visible");
      const back = yield* Queue.take(seen);
      main.show("hidden");
      main.dispatchEvent(new Event("blur"));
      const coveredAgain = yield* Queue.take(seen);
      main.show("visible");
      main.dispatchEvent(new Event("focus"));
      const backAgain = yield* Queue.take(seen);
      expect([start, covered, back, coveredAgain, backAgain]).toEqual([
        true,
        false,
        true,
        false,
        true,
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "counts the settings window, which Obsidian opens with no window-open event, and sees the return while it is open",
  () =>
    Effect.gen(function* () {
      const main = new FakeWindow();
      main.focused = true;
      const settings = new FakeWindow();
      let active = main;
      const seen = yield* Queue.unbounded<boolean>();
      const next = Queue.take(seen);
      yield* Stream.runForEach(
        windowFocus(Stream.never, Effect.succeed([main]), {
          main,
          active: () => active,
        }),
        (on) => Queue.offer(seen, on),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      const start = yield* next;
      active = settings;
      settings.focus();
      main.blur();
      main.show("hidden");
      settings.show("hidden");
      const covered = yield* next;
      main.dispatchEvent(new Event("focus"));
      main.show("visible");
      settings.show("visible");
      const back = yield* next;
      settings.dispatchEvent(new Event("pagehide"));
      const closed = yield* next;
      active = main;
      settings.blur();
      main.focus();
      const inMain = yield* next;
      expect([start, covered, back, closed, inMain]).toEqual([
        true,
        false,
        true,
        false,
        true,
      ]);
    }).pipe(Effect.scoped),
);

it.effect("counts a popout window that was open before the subscription", () =>
  Effect.gen(function* () {
    const main = new FakeWindow();
    const popout = new FakeWindow();
    const seen = yield* Queue.unbounded<boolean>();
    const fiber = yield* Stream.runForEach(
      windowFocus(Stream.never, Effect.succeed([main, popout]), {
        main,
        active: () => main,
      }),
      (on) => Queue.offer(seen, on),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    const item = yield* Queue.take(seen);
    expect(item).toBe(false);
    popout.focus();
    const afterPopoutFocus = yield* Queue.take(seen);
    expect(afterPopoutFocus).toBe(true);
    yield* Fiber.interrupt(fiber);
  }),
);

it.effect(
  "reports the key and pointer input of each app window, at most once in 10 seconds of a window",
  () =>
    Effect.gen(function* () {
      const main = new FakeWindow();
      const popout = new FakeWindow();
      let active = main;
      const changes = yield* PubSub.unbounded<WindowChange>();
      const seen = yield* Queue.unbounded<void>();
      yield* Stream.runForEach(
        windowInput(Stream.fromPubSub(changes), Effect.succeed([popout]), {
          main,
          active: () => active,
        }),
        () => Queue.offer(seen, undefined),
      ).pipe(Effect.forkScoped({ startImmediately: true }));
      const settled = Effect.gen(function* () {
        for (let turn = 0; turn < 10; turn++) yield* Effect.yieldNow;
      });
      const quiet = Effect.andThen(
        settled,
        Effect.map(Queue.size(seen), (size) => expect(size).toBe(0)),
      );
      popout.input("pointerdown", 1_000);
      yield* Queue.take(seen);
      popout.input("keydown", 5_000);
      yield* quiet;
      main.input("pointermove", 2_000);
      yield* Queue.take(seen);
      popout.input("wheel", 11_000);
      yield* Queue.take(seen);
      main.input("focus", 30_000);
      yield* quiet;
      yield* PubSub.publish(changes, { _tag: "window-close", window: popout });
      yield* settled;
      popout.input("keydown", 60_000);
      yield* quiet;
      main.input("keydown", 60_000);
      yield* Queue.take(seen);
      const settings = new FakeWindow();
      active = settings;
      main.blur();
      settings.input("pointerdown", 80_000);
      yield* Queue.take(seen);
    }).pipe(Effect.scoped),
);
