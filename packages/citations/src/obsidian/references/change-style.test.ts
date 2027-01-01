import { Option } from "effect";
import { expect, it, vi } from "vitest";

import { referenceActions } from "#__fixtures__/reference-actions.ts";

it("gives no style action on a host with no choice of a style", () => {
  const { onChangeStyle } = referenceActions({ onChangeStyle: Option.none() });
  expect(onChangeStyle).toEqual(Option.none());
});

it("takes the user to the choice of a style", () => {
  const choose = vi.fn();
  const { onChangeStyle } = referenceActions({
    onChangeStyle: Option.some(choose),
  });
  Option.getOrThrow(onChangeStyle)();
  expect(choose).toHaveBeenCalledOnce();
});
