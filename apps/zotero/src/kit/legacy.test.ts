import { Effect, Layer, ManagedRuntime } from "effect";
import { expect, it } from "vitest";

import { legacy } from "./legacy.ts";

it("releases a registration that finishes after the dispose of its runtime began", async () => {
  const released: string[] = [];
  const registration = (name: string): Disposable => ({
    [Symbol.dispose]: () => {
      released.push(name);
    },
  });
  const called = Promise.withResolvers<void>();
  const held = Promise.withResolvers<Disposable>();
  const runtime = ManagedRuntime.make(
    Layer.effectDiscard(
      Effect.gen(function* () {
        yield* legacy(() => registration("menus"));
        yield* legacy(() => {
          called.resolve();
          return held.promise;
        });
      }),
    ),
  );
  const built = runtime.context().catch(() => {});
  await called.promise;

  const disposed = runtime.dispose();
  held.resolve(registration("notify"));
  await disposed;
  await built;

  expect(released).toEqual(["notify", "menus"]);
});
