import { Effect } from "effect";

/**
 * A module that is not on Effect yet, as a scoped resource: the scope that
 * acquires it disposes it. This goes when the last such module moves.
 */
export const legacy = <A extends Disposable | AsyncDisposable>(
  register: () => A | Promise<A>,
) => Effect.acquireDisposable(Effect.promise(async () => await register()));
