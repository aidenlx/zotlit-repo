import { Effect } from "effect";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import { answerOf } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRun } from "@zotlit/obsidian-kit/view-runner.ts";

export interface LibrarySelection {
  readonly key: string | null;
}
export const makeLibraryModel = () => ({
  selection: Atom.make<LibrarySelection>({ key: null }),
});
export const patchSelection =
  (patch: Partial<LibrarySelection>) =>
  (state: LibrarySelection): LibrarySelection =>
    Object.entries(patch).every(
      ([key, value]) => state[key as keyof LibrarySelection] === value,
    )
      ? state
      : { ...state, ...patch };

export const waitForRead = <A, E>(
  registry: ViewRegistryHandle,
  atom: Atom.Atom<AsyncResult.AsyncResult<A, E>>,
): Effect.Effect<void> =>
  AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true }).pipe(
    Effect.exit,
    Effect.asVoid,
  );

export const waitForReads = (
  registry: ViewRegistryHandle,
  ...atoms: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>[]
): Effect.Effect<void> =>
  Effect.forEach(atoms, (atom) => waitForRead(registry, atom), {
    concurrency: "unbounded",
    discard: true,
  });

export function readOnView(
  run: ViewRun,
  registry: ViewRegistryHandle,
  ...atoms: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>[]
): Promise<boolean> {
  return answerOf(
    run(Effect.as(waitForReads(registry, ...atoms), true)),
    false,
  );
}
