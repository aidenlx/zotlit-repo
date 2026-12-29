import type { Scope } from "effect";
import { Context, Effect, Layer } from "effect";
import { around } from "monkey-around";

type Request = _ZoteroTypes.HTTP["request"];
export type RequestArgs = Parameters<Request>;
export type Send = (...args: RequestArgs) => ReturnType<Request>;

/**
 * Runs inside Zotero's own call, so it chooses at once: it returns the answer
 * of a call that it takes, or undefined to give the call to Zotero. `send`
 * calls Zotero.HTTP.request past the patch.
 */
type Intercept = (
  args: RequestArgs,
  send: Send,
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
  intercept: (decide) =>
    Effect.acquireRelease(
      Effect.sync(() =>
        around(Zotero.HTTP, {
          request: (next) =>
            function (this: unknown, ...args: RequestArgs) {
              const send: Send = (...sent) => next.apply(this, sent);
              return decide(args, send) ?? next.apply(this, args);
            },
        }),
      ),
      (remove) => Effect.sync(remove),
    ),
});
