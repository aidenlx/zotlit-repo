import { expect, it } from "vitest";

import { makePhoneStore } from "./phone-store.ts";

function obsidian() {
  const platform = { isPhone: false };
  const watchers = new Set<() => void>();
  const store = makePhoneStore(platform, (mayHaveChanged) => {
    watchers.add(mayHaveChanged);
    return () => watchers.delete(mayHaveChanged);
  });
  const seen: boolean[] = [];
  const stop = store.subscribe(() => seen.push(store.isPhone()));
  return {
    seen,
    stop,
    bodyChanges: (isPhone = platform.isPhone) => {
      platform.isPhone = isPhone;
      for (const watcher of watchers) watcher();
    },
  };
}

it("tells each change between tablet and phone, and no other change of the body", () => {
  const { bodyChanges, seen } = obsidian();
  bodyChanges();
  expect(seen).toEqual([]);
  bodyChanges(true);
  bodyChanges();
  bodyChanges(false);
  expect(seen).toEqual([true, false]);
});
