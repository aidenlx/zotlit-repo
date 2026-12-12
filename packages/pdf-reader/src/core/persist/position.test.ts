import { expect, it } from "vitest";

import { readPlace } from "#/core/persist/position.ts";

it("reads the place of a history entry, and no place from an entry that holds none or a broken one", () => {
  const place = { pageIndex: 2, left: -20, top: 735.75, zoom: 1.6 } as const;
  expect(readPlace(place)).toEqual(place);
  expect(readPlace({ ...place, zoom: "page-fit" })).toEqual({
    ...place,
    zoom: "page-fit",
  });
  expect(
    [
      undefined,
      null,
      "#page=3",
      { pageIndex: 2, left: -20, top: 735.75 },
      { ...place, top: Number.NaN },
      { ...place, zoom: "fit" },
    ].map(readPlace),
  ).toEqual(Array(6).fill(null));
});
