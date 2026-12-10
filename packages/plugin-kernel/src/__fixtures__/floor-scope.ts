import { createContext, runInContext } from "node:vm";

import type { Floor } from "#worker/fills.ts";
import { floorApis } from "#worker/fills.ts";

export interface FloorScope {
  readonly scope: object;
  readonly run: (source: string) => unknown;
}

function withoutStatic(owner: object, name: string): object {
  if (Reflect.deleteProperty(owner, name)) return owner;
  const native = owner as (...args: unknown[]) => unknown;
  const bare = function (this: unknown, ...args: unknown[]) {
    return Reflect.apply(native, this, args);
  };
  const own = Object.getOwnPropertyDescriptors(native);
  Reflect.deleteProperty(own, name);
  Object.defineProperties(bare, own);
  return bare;
}

export function floorScope(
  floor: Floor,
  host: Record<string, unknown> = {},
): FloorScope {
  const context = createContext({ ...host });
  const run = (source: string): unknown => runInContext(source, context);
  const scope = run("globalThis") as object;
  const get = (name: string) => Reflect.get(scope, name) as object;
  const paths = floorApis(floor).map(
    (api) => api.split(".") as [string, string?, string?],
  );
  // A global goes after its own methods.
  for (const [owner, member, method] of paths.toSorted(
    (a, b) => b.length - a.length,
  )) {
    if (member === undefined) Reflect.deleteProperty(scope, owner);
    else if (method === undefined)
      Reflect.set(scope, owner, withoutStatic(get(owner), member));
    else
      Reflect.deleteProperty(
        Reflect.get(get(owner), "prototype") as object,
        method,
      );
  }
  return { scope, run };
}
