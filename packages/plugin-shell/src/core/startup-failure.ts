import { Cause, Effect, Layer } from "effect";

import { cannotFail } from "@zotlit/shared/cannot-fail";

export class ServiceStartupFailed extends Error {
  override readonly name = "ServiceStartupFailed";

  readonly service: string;
  override readonly cause: Cause.Cause<unknown>;

  constructor(service: string, cause: Cause.Cause<unknown>) {
    super(`${service} failed to start`);
    this.service = service;
    this.cause = cause;
  }
}

export function startupFailureOf(
  error: unknown,
): ServiceStartupFailed | undefined {
  if (error instanceof ServiceStartupFailed) return error;
  return error instanceof Error && error.cause instanceof ServiceStartupFailed
    ? error.cause
    : undefined;
}

/** Names a defect by the innermost layer that fails, and passes an interruption through. */
export function startingAs(service: string) {
  return <A, R>(layer: Layer.Layer<A, never, R>): Layer.Layer<A, never, R> =>
    layer.pipe(
      Layer.catchCause((cause) =>
        Layer.effectContext<A, never, never>(
          Cause.hasInterruptsOnly(cause) ||
            startupFailureOf(Cause.squash(cause))
            ? Effect.failCause(cause)
            : cannotFail(
                "A service layer has no typed startup failure: a defect while it starts is named by its service",
                new ServiceStartupFailed(service, cause),
              ),
        ),
      ),
    );
}
