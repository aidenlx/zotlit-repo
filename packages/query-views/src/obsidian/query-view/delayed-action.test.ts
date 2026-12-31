import { expect, it, vi } from "vitest";

import type { TimerHost } from "./delayed-action.ts";
import { DelayedAction } from "./delayed-action.ts";

it("replaces a pending action and runs the latest one once after the delay", () => {
  const callbacks = new Map<number, () => void>();
  let next = 0;
  const host: TimerHost = {
    setTimeout: vi.fn((callback: () => void) => {
      const id = ++next;
      callbacks.set(id, callback);
      return id;
    }),
    clearTimeout: vi.fn((id: number) => callbacks.delete(id)),
  };
  const action = new DelayedAction(300);
  const first = vi.fn();
  const latest = vi.fn();

  action.schedule(host, first);
  action.schedule(host, latest);
  expect(host.clearTimeout).toHaveBeenCalledWith(1);
  expect(callbacks.has(1)).toBe(false);
  callbacks.get(2)!();
  callbacks.get(2)?.();
  expect(first).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledTimes(1);
});

it("runs an action with no delay in a later task, not while it is scheduled", () => {
  const callbacks: (() => void)[] = [];
  const host: TimerHost = {
    setTimeout: vi.fn((callback: () => void) => callbacks.push(callback)),
    clearTimeout: vi.fn(),
  };
  const action = vi.fn();

  new DelayedAction(0).schedule(host, action);
  expect(host.setTimeout).toHaveBeenCalledWith(expect.any(Function), 0);
  expect(action).not.toHaveBeenCalled();
  callbacks[0]!();
  expect(action).toHaveBeenCalledTimes(1);
});

it("cancels a pending action", () => {
  const callback = vi.fn();
  const host: TimerHost = {
    setTimeout: vi.fn(() => 7),
    clearTimeout: vi.fn(),
  };
  const action = new DelayedAction(300);
  action.schedule(host, callback);
  action.cancel();
  expect(host.clearTimeout).toHaveBeenCalledWith(7);
  expect(callback).not.toHaveBeenCalled();
});

it("runs once in each delay for a series of calls that does not end", () => {
  vi.useFakeTimers();
  using timers = new DisposableStack();
  timers.defer(() => vi.useRealTimers());
  const host: TimerHost = {
    setTimeout: (callback, delay) => Number(setTimeout(callback, delay)),
    clearTimeout: (id) => clearTimeout(id),
  };
  const replan = vi.fn();
  const action = new DelayedAction(300);
  for (let at = 0; at < 1200; at += 10) {
    action.scheduleUnlessPending(host, replan);
    vi.advanceTimersByTime(10);
  }
  expect(replan).toHaveBeenCalledTimes(4);
});
