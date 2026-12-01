// Copyright 2018-2026 the Deno authors. MIT license.
import { describe, expect, it } from "vitest";

import type { DebouncedFunction } from "./debounce.ts";
import { debounce } from "./debounce.ts";

describe("debounce()", () => {
  it("handles called", () => {
    let called = 0;
    const d = debounce(() => called++, 100);
    d();
    d();
    d();
    expect(called).toBe(0);
    expect(d.pending).toBe(true);
    d.flush();
    expect(called).toBe(1);
    expect(d.pending).toBe(false);
  });

  it("handles cancelled", () => {
    let called = 0;
    const d = debounce(() => called++, 100);
    d();
    d();
    d();
    expect(called).toBe(0);
    expect(d.pending).toBe(true);
    d.clear();
    expect(called).toBe(0);
    expect(d.pending).toBe(false);
  });

  it("handles flush", () => {
    let called = 0;
    const d = debounce(() => called++, 100);
    d();
    d();
    d();
    expect(called).toBe(0);
    expect(d.pending).toBe(true);
    d.flush();
    expect(called).toBe(1);
    expect(d.pending).toBe(false);
  });

  it("handles params and context", () => {
    const params: Array<string | number> = [];
    const d: DebouncedFunction<[string, number]> = debounce(function (
      param1: string,
      param2: number,
    ) {
      expect(d.pending).toBe(false);
      params.push(param1);
      params.push(param2);
      expect(this).toBe(d);
    }, 100);
    // @ts-expect-error Argument of type 'number' is not assignable to parameter of type 'string'.
    d(1, 1);
    d("foo", 1);
    d("bar", 1);
    d("baz", 1);
    expect(params.length).toBe(0);
    expect(d.pending).toBe(true);
    d.flush();
    expect(params).toEqual(["baz", 1]);
    expect(d.pending).toBe(false);
  });

  it("handles number and string types", () => {
    const params: Array<string> = [];
    const fn = (param: string) => params.push(param);
    const d: DebouncedFunction<[string]> = debounce(fn, 100);
    // @ts-expect-error Argument of type 'number' is not assignable to parameter of type 'string'.
    d(1);
    d("foo");
    expect(params.length).toBe(0);
    expect(d.pending).toBe(true);
    d.flush();
    expect(params).toEqual(["foo"]);
    expect(d.pending).toBe(false);
  });

  it("flush is a no-op when nothing is pending", () => {
    let called = 0;
    const d = debounce(() => called++, 100);
    d.flush();
    expect(called).toBe(0);
    expect(d.pending).toBe(false);
  });

  it("clear is a no-op when nothing is pending", () => {
    let called = 0;
    const d = debounce(() => called++, 100);
    d.clear();
    expect(called).toBe(0);
    expect(d.pending).toBe(false);
  });

  it("double flush only calls fn once", () => {
    let called = 0;
    const d = debounce(() => called++, 100);
    d();
    d.flush();
    d.flush();
    expect(called).toBe(1);
    expect(d.pending).toBe(false);
  });

  it("throws on invalid wait values", () => {
    const fn = () => {};
    for (const wait of [0.5, -1, Number.NaN, Infinity]) {
      expect(() => debounce(fn, wait)).toThrow(
        new RangeError("'wait' must be a positive integer"),
      );
    }
  });

  it("re-invocation after flush re-schedules", () => {
    let called = 0;
    const d = debounce(() => called++, 50);
    d();
    d.flush();
    expect(called).toBe(1);
    expect(d.pending).toBe(false);
    d();
    expect(d.pending).toBe(true);
    d.flush();
    expect(called).toBe(2);
    expect(d.pending).toBe(false);
  });

  it("abort signal clears pending call", () => {
    let called = 0;
    const controller = new AbortController();
    const d = debounce(() => called++, 100, { signal: controller.signal });
    d();
    expect(d.pending).toBe(true);
    controller.abort();
    expect(called).toBe(0);
    expect(d.pending).toBe(false);
  });

  it("abort signal after flush does not interfere", () => {
    let called = 0;
    const controller = new AbortController();
    const d = debounce(() => called++, 100, { signal: controller.signal });
    d();
    d.flush();
    expect(called).toBe(1);
    controller.abort();
    expect(called).toBe(1);
  });

  it("throws if signal is already aborted", () => {
    expect(() =>
      debounce(() => {}, 100, { signal: AbortSignal.abort() }),
    ).toThrow(DOMException);
  });
});
