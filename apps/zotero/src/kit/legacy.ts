import { Effect } from "effect";

export const legacy = <A extends Disposable | AsyncDisposable>(
  register: () => A | Promise<A>,
) => Effect.acquireDisposable(Effect.promise(async () => await register()));
