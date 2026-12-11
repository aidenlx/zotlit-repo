import { describe, expect, it } from "vitest";

import { cardItem, previewItem } from "./card-data.ts";

const author = (n: number) => ({
  family: `Family${n}`,
  given: `Given${n}`,
  literal: null,
  role: "author",
  fullName: `Given${n} Family${n}`,
});

describe("the header of the Reading Card", () => {
  it("previews the creator line of the row before the card reads its Item", () => {
    const item = previewItem({
      title: "A paper",
      creatorLine: {
        shortNames: ["Family1", "Family2", "Family3"],
        fullNames: ["Given1 Family1", "Given2 Family2", "Given3 Family3"],
        count: 12,
      },
      publicationTitle: "Nature",
      volume: "7",
      "date.year": 2020,
    });
    expect(item.creators).toBe(
      "Given1 Family1, Given2 Family2, Given3 Family3 et al.",
    );
    expect(item.venue).toBe("Nature, 7 · 2020");
  });

  it("names the first ten creators of the read Item", () => {
    const creators = Array.from({ length: 12 }, (_, n) => author(n + 1));
    expect(cardItem({ creators }, null, []).creators).toBe(
      `${creators
        .slice(0, 10)
        .map(({ fullName }) => fullName)
        .join(", ")} et al.`,
    );
    expect(
      cardItem({ creators: creators.slice(0, 2) }, null, []).creators,
    ).toBe("Given1 Family1, Given2 Family2");
  });
});
