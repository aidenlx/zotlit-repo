import { expect, it, vi } from "vitest";

import { phoneBars } from "./host-bars.ts";

it("needs both directions of the phone API and leaves a foldable alone", () => {
  const nav = { hideNavigation: vi.fn(), restoreNavigation: vi.fn() };
  expect(phoneBars(null, false)).toBeNull();
  expect(phoneBars({ hideNavigation: nav.hideNavigation }, false)).toBeNull();
  expect(
    phoneBars({ restoreNavigation: nav.restoreNavigation }, false),
  ).toBeNull();
  expect(phoneBars(nav, true)).toBeNull();
});

it("the tab in front keeps the bars away and releases them when covered", () => {
  const nav = { hideNavigation: vi.fn(), restoreNavigation: vi.fn() };
  using tab = phoneBars(nav, false)!();
  tab.sync(false, false);
  expect(nav.hideNavigation).not.toHaveBeenCalled();
  tab.sync(true, false);
  tab.sync(true, true);
  tab.sync(true, false);
  expect(nav.hideNavigation).toHaveBeenCalledTimes(2);
  tab.sync(false, true);
  expect(nav.restoreNavigation).toHaveBeenCalledOnce();
});

it("closing the old tab cannot restore the bars over the new reader", () => {
  const nav = { hideNavigation: vi.fn(), restoreNavigation: vi.fn() };
  const take = phoneBars(nav, false)!;
  const first = take();
  first.sync(true, false);
  const next = take();
  next.sync(true, true);
  first[Symbol.dispose]();
  expect(nav.restoreNavigation).not.toHaveBeenCalled();
  next[Symbol.dispose]();
  expect(nav.restoreNavigation).toHaveBeenCalledOnce();
});
