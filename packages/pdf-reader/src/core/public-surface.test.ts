import type { PdfReader } from "#/core/types.ts";
import type { Pipeable } from "effect/Pipeable";
import { expectTypeOf, it } from "vitest";

type Depth = [never, 0, 1, 2, 3, 4, 5];

/** The path to each Effect value (Effect, Stream, Layer, Option, Scope and the other Pipeable types) that a value of T gives through its members, call signatures and Promises. */
type EffectPaths<T, P extends string, D extends number = 6> = [D] extends [
  never,
]
  ? never
  : 0 extends 1 & T
    ? never
    : T extends Pipeable
      ? P
      : T extends
            | Node
            | Window
            | Event
            | string
            | number
            | boolean
            | bigint
            | symbol
            | null
            | undefined
        ? never
        : T extends (...args: infer A) => infer R
          ? | EffectPaths<R, `${P}()`, Depth[D]>
            | EffectPaths<A[number], `${P}(arg)`, Depth[D]>
          : T extends PromiseLike<infer V>
            ? EffectPaths<V, `${P}<>`, Depth[D]>
            : T extends object
              ? {
                  [K in keyof T & string]-?: EffectPaths<
                    T[K],
                    `${P}.${K}`,
                    Depth[D]
                  >;
                }[keyof T & string]
              : never;

// Each plugin bundles its own copy of Effect, so a value of one copy fails the checks of the other (docs/adr/0098-zotlit-and-zotlit-reader-cooperate-through-a-versioned-workspace-handshake.md). A path in the type error is a member that gives an Effect value: give a Promise, a callback or a Disposable there.
type PlainSurface<Paths extends never> = Paths;

it("gives no Effect value through a member of the PdfReader", () => {
  expectTypeOf<PlainSurface<EffectPaths<PdfReader, "PdfReader">>>().toBeNever();
});
