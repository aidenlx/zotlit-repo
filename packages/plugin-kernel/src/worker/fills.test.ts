import { describe, expect, it, vi } from "vitest";

import { fillMissing, missingFloorApis } from "./fills.ts";
import { ZOTLIT_FLOOR } from "./zotlit-floor.ts";

function scopeWithout(api: string): object {
  const [owner, member] = api.split(".");
  return new Proxy(globalThis, {
    get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      if (key !== owner) return value;
      if (member === undefined) return undefined;
      return new Proxy(
        {},
        {
          get: (_, name): unknown =>
            name === member ? undefined : Reflect.get(value as object, name),
        },
      );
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

  it.each(["Temporal", "DisposableStack", "Symbol.dispose", "Error.isError"])(
    "loads the floor piece once where %s is missing",
    async (api) => {
      const scope = scopeWithout(api);
      expect(missingFloorApis(scope, ZOTLIT_FLOOR)).toContain(api);
      const floor = vi.fn();
      await fillMissing(scope, ZOTLIT_FLOOR, { floor });
      expect(floor).toHaveBeenCalledTimes(1);
    },
  );

  it("fails when the floor piece fails to load", async () => {
    await expect(
      fillMissing(scopeWithout("Temporal"), ZOTLIT_FLOOR, {
        floor: () => Promise.reject(new Error("no piece")),
      }),
    ).rejects.toThrow("no piece");
  });
});
