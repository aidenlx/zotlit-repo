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

export function floorScope(floor: Floor): FloorScope {
  const context = createContext({});
  const run = (source: string): unknown => runInContext(source, context);
  const scope = run("globalThis") as object;
  const get = (name: string) => Reflect.get(scope, name) as object;
  for (const api of floorApis(floor)) {
    const [owner, member] = api.split(".") as [string, string?];
    if (member === undefined) Reflect.deleteProperty(scope, owner);
    else Reflect.set(scope, owner, withoutStatic(get(owner), member));
  }
  return { scope, run };
}
