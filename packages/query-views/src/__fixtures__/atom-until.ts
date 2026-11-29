import type * as Atom from "effect/reactivity/Atom";

import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";

export function untilAtom<A>(
  registry: ViewRegistryHandle,
  atom: Atom.Atom<A>,
  holds: (value: A) => boolean,
): Promise<void> {
  return new Promise((resolve) => {
    if (holds(registry.get(atom))) return resolve();
    const off = registry.subscribe(atom, (value) => {
      if (!holds(value)) return;
      off();
      resolve();
    });
  });
}
