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
  [
    "The spread of SARS-CoV-2 and COVID-19 in the USA: a review",
    "The spread of SARS-CoV-2 and COVID-19 in the USA: a review",
  ],
  ["Who is WHO? a review", "Who is WHO? a review"],
  ["Memory. a review", "Memory. A review"],
  ["Memory—a review", "Memory—A review"],
  ["Memory - a review", "Memory—A review"],
  ["memory: a review", "memory: A review"],
  ["Memory: <i>in vivo</i> work", "Memory: <i>In vivo</i> work"],
  ["Memory: “a review” of things", "Memory: “A review” of things"],
  ["Memory:  a review", "Memory: A review"],
  ["Memory: iPhone use", "Memory: iPhone use"],
  ["Memory: ﬁnal", "Memory: FInal"],
  ["Memory: ǆ word", "Memory: Ǆ word"],
  ["Mémoire : une revue", "Mémoire: Une revue"],
  ["Rights &amp; duties", "Rights & duties"],
  ["Rights &lt;b&gt; duties", "Rights &lt;b&gt; duties"],
  ["P &#60; 0.05 &#x3c; x", "P < 0.05 < x"],
  ["COVID-19 vaccines: mRNA platforms", "COVID-19 vaccines: mRNA platforms"],
  ["Older adults: eHealth use", "Older adults: eHealth use"],
  ["Soil chemistry: pH and growth", "Soil chemistry: pH and growth"],
  ["Deep learning in MRI: a review", "Deep learning in MRI: a review"],
  [
    "Mental health during COVID-19: a review",
    "Mental health during COVID-19: A review",
  ],
  ["The future of AI: a survey", "The future of AI: a survey"],
])("prepares the APA title %s", (title, expected) => {
  const item = { id: "k", type: "book", title };
  expect(prepareItems([item], apa)[0]?.title).toBe(expected);
});

it.each([
  ["chapter", "Studies of DNA: a handbook"],
  ["article-journal", "Annals of DNA: a journal"],
])("preserves the acronym in the %s container title", (type, container) => {
  const item = { id: "k", type, title: "x", "container-title": container };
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
  ["the study of things", "English", "en"],
  ["the study of things", "eng", "en"],
  ["the study of things", "en-GB", "en-GB"],
  ["the study of things", "English (US)", "English (US)"],
  ["étude des choses", "French", "French"],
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
