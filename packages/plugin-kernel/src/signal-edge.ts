import { Cause, Exit } from "effect";

/** Only a cause with nothing but interrupts can give the abort reason or `released`; a failure beside an interrupt propagates. */
export function settleAtEdge<A, E>(
  exit: Exit.Exit<A, E>,
  signal: AbortSignal | undefined,
  released?: () => A,
): A {
  if (Exit.isSuccess(exit)) return exit.value;
  if (Cause.hasInterruptsOnly(exit.cause)) {
    if (signal?.aborted) throw signal.reason;
    if (released !== undefined) return released();
  }
  throw Cause.squash(exit.cause);
}
