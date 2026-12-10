import { describe, expect, it, vi } from "vitest";

import { fillMissing, missingFloorApis } from "./fills.ts";
import { ZOTLIT_FLOOR } from "./zotlit-floor.ts";

function scopeWithout(api: string): object {
  const [owner, ...rest] = api.split(".");
  const hide = (target: object, name: string): object =>
    new Proxy(
      {},
      {
        get: (_, key): unknown =>
          key === name ? undefined : Reflect.get(target, key),
      },
    );
  return new Proxy(globalThis, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (key !== owner) return value;
      if (rest.length === 0) return undefined;
      if (rest[0] !== "prototype") return hide(value as object, rest[0]!);
      const { prototype } = value as { prototype: object };
      return { prototype: hide(prototype, rest[1]!) };
    },
  });
}

describe("fillMissing", () => {
  it("loads no floor piece where the runtime gives every floor API", async () => {
    expect(missingFloorApis(globalThis, ZOTLIT_FLOOR)).toEqual([]);
    const floor = vi.fn();
    await fillMissing(globalThis, ZOTLIT_FLOOR, { floor });
    expect(floor).not.toHaveBeenCalled();
  });

  it.each([
    "Temporal",
    "URLPattern",
    "DisposableStack",
    "Iterator",
    "Symbol.dispose",
    "RegExp.escape",
    "Error.isError",
    "Set.prototype.union",
    "Iterator.prototype.toArray",
  ])("loads the floor piece once where %s is missing", async (api) => {
    const scope = scopeWithout(api);
    expect(missingFloorApis(scope, ZOTLIT_FLOOR)).toContain(api);
    const floor = vi.fn();
    await fillMissing(scope, ZOTLIT_FLOOR, { floor });
    expect(floor).toHaveBeenCalledTimes(1);
  });

  it("makes Error.captureStackTrace a no-op where it is missing", async () => {
    const BareError = class {};
    await fillMissing({ Error: BareError }, ZOTLIT_FLOOR, { floor: () => {} });
    expect(Reflect.get(BareError, "captureStackTrace")).toBeTypeOf("function");
  });

  it("fails when the floor piece fails to load", async () => {
    await expect(
      fillMissing(scopeWithout("Temporal"), ZOTLIT_FLOOR, {
        floor: () => Promise.reject(new Error("no piece")),
      }),
    ).rejects.toThrow("no piece");
  });
});
