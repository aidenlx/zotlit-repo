import { expect, it } from "vitest";

import { prepareItems } from "./prepare-items.ts";

const apa =
  "<style><info><id>http://www.zotero.org/styles/apa</id></info></style>";

it.each([
  ["Memory: a review", "Memory: A review"],
  ["Memory: β cells", "Memory: β cells"],
  ["memory--a review: more", "Memory—A review: More"],
  ["What? a look! another", "What? A look! Another"],
  ["Repair of DNA: a review", "Repair of DNA: a review"],
  ['Memory: "a review" of things', 'Memory: "a review" of things'],
  ["Memory. a review", "Memory. A review"],
  ["Memory—a review", "Memory—A review"],
  ["Memory - a review", "Memory—A review"],
  ["memory: a review", "memory: A review"],
  ["Memory: <i>in vivo</i> work", "Memory: <i>In vivo</i> work"],
  ["Memory: “a review” of things", "Memory: “A review” of things"],
  ["Memory:  a review", "Memory: A review"],
  ["Memory: ﬁnal", "Memory: FInal"],
  ["Memory: ǆ word", "Memory: Ǆ word"],
  ["Mémoire : une revue", "Mémoire: Une revue"],
  ["Rights &amp; duties", "Rights & duties"],
  ["Rights &lt;b&gt; duties", "Rights &lt;b&gt; duties"],
  ["P &#60; 0.05 &#x3c; x", "P < 0.05 < x"],
  ["COVID-19 vaccines: mRNA platforms", "COVID-19 vaccines: mRNA platforms"],
  [
    "Mental health during COVID-19: a review",
    "Mental health during COVID-19: A review",
  ],
])("prepares the APA title %s", (title, expected) => {
  const item = { id: "k", type: "book", title };
  expect(prepareItems([item], apa)[0]?.title).toBe(expected);
});

it("uses the item language for the initial of a subtitle", () => {
  const item = {
    id: "k",
    type: "book",
    title: "Eğitim: ilköğretim okulları",
    language: "tr",
  };
  expect(prepareItems([item], apa)[0]?.title).toBe(
    "Eğitim: İlköğretim okulları",
  );
});

it("preserves the acronym in a chapter’s container title", () => {
  const item = {
    id: "k",
    type: "chapter",
    title: "x",
    "container-title": "Studies of DNA: a handbook",
  };
  expect(prepareItems([item], apa)).toEqual([{ ...item, title: "X" }]);
});

it.each([
  [
    "https://x.org/?a=1&copy;=2&lang=en&amp;b=3",
    "https://x.org/?a=1©=2&lang=en&b=3",
  ],
  [
    "https://x.org/?a=1&copy=2&lt=3&section=4",
    "https://x.org/?a=1&copy=2&lt=3&section=4",
  ],
])("decodes only terminated entities in %s", (URL, expected) => {
  const item = { id: "k", type: "book", title: "X", URL };
  expect(prepareItems([item], apa)).toEqual([{ ...item, URL: expected }]);
});

it.each([
  ["Memory: a review", "en", "en"],
  ["the study of things", "English (US)", "English (US)"],
])(
  "leaves Chicago casing to the style for %s (%s)",
  (title, language, expected) => {
    const item = { id: "k", type: "book", title, language };
    expect(
      prepareItems([item], apa.replace("apa", "chicago-author-date")),
    ).toEqual([{ ...item, language: expected }]);
  },
);

it("uses a matching short title to split even after an acronym", () => {
  const item = {
    id: "k",
    type: "book",
    title: "Repair of DNA: a review",
    "title-short": "Repair of DNA",
  };
  expect(prepareItems([item], apa)[0]?.title).toBe("Repair of DNA: A review");
});
