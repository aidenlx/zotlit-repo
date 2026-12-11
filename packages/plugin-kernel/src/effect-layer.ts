import * as Cause from "effect/Cause";
import * as NativeEffect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";

import { withLogCategory } from "./effect-log.ts";
import { runtimeServices } from "./effect-services.ts";

/**
 * A synchronous read from a graph that acquires asynchronously throws
 * `AsyncFiberError` until `runtime.context()` resolves; `startRuntime`
 * resolves after it. The disposal is on `stack` before the lazy acquisition
 * starts, so the owner can roll back a partial acquisition.
 */
export function buildRuntime<R>(
  layer: Layer.Layer<R>,
  stack: AsyncDisposableStack,
): ManagedRuntime.ManagedRuntime<R, never> {
  const runtime = ManagedRuntime.make(
    Layer.provideMerge(layer, Layer.succeedContext(runtimeServices)),
  );
  stack.defer(() =>
    NativeEffect.runPromiseWith(runtimeServices)(
      runtime.disposeEffect.pipe(
        NativeEffect.catchCause((cause) =>
          NativeEffect.logError("Could not close the services").pipe(
            NativeEffect.annotateLogs({ error: Cause.squash(cause) }),
          ),
        ),
        withLogCategory("services"),
      ),
    ),
  );
  return runtime;
}

export async function startRuntime<R>(
  layer: Layer.Layer<R>,
  stack: AsyncDisposableStack,
): Promise<ManagedRuntime.ManagedRuntime<R, never>> {
  const runtime = buildRuntime(layer, stack);
  await runtime.context();
  return runtime;
}
