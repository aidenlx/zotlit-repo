import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

export const whenAtom = <A>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<A>,
  ready: (value: A) => boolean,
): Promise<void> =>
  ready(registry.get(atom))
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        const release = registry.subscribe(atom, (value) => {
          if (!ready(value)) return;
          release();
          resolve();
        });
      });
