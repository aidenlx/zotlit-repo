import type { Scope } from "effect";
import { Context, Effect, Layer } from "effect";
import { around } from "monkey-around";

type Request = _ZoteroTypes.HTTP["request"];
export type RequestArgs = Parameters<Request>;
export type RequestUnpatched = (...args: RequestArgs) => ReturnType<Request>;

type Intercept = (
  args: RequestArgs,
  requestUnpatched: RequestUnpatched,
) => ReturnType<Request> | undefined;

export class ZoteroHttpPatch extends Context.Service<
  ZoteroHttpPatch,
  {
    readonly intercept: (
      decide: Intercept,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("zotlit/zotero/ZoteroHttpPatch") {}

export const layerZoteroHttpPatch = Layer.succeed(ZoteroHttpPatch, {
  intercept: Effect.fn("ZoteroHttpPatch.intercept")((decide: Intercept) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        around(Zotero.HTTP, {
          request: (next) =>
            function (this: unknown, ...args: RequestArgs) {
              const requestUnpatched: RequestUnpatched = (...sent) =>
                next.apply(this, sent);
              return decide(args, requestUnpatched) ?? next.apply(this, args);
            },
        }),
      ),
      (remove) => Effect.sync(remove),
    ),
  ),
});
