import { describe, expect, it } from "vitest";

import { askState, FIRST_ASK, savedAsk } from "./saved.ts";

describe("savedAsk", () => {
  it("brings back the text, the pressed kinds and the sort that a leaf saved", () => {
    const ask = {
      text: "attention tag:method",
      kinds: ["abstract"],
      sort: "year",
    } as const;
    expect(savedAsk(askState(ask))).toEqual(ask);
  });

  it("keeps each saved part that is still valid, and starts the rest anew", () => {
    expect(
      savedAsk({ text: "memory", kinds: ["note"], sort: "pages" }),
    ).toEqual({
      ...FIRST_ASK,
      text: "memory",
    });
    expect(savedAsk({ kinds: ["annotation", "annotation"] })).toEqual({
      ...FIRST_ASK,
      kinds: ["annotation"],
    });
    expect(savedAsk(null)).toEqual(FIRST_ASK);
  });
});
