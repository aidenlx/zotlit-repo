import type { CitableItem } from "#queries/citable-items.ts";
import { describe, expect, it } from "vitest";

import { CitationDictionary, citationsIn } from "./match-citations.ts";

const item = (
  itemID: number,
  names: readonly string[],
  fields: CitableItem["fields"],
): CitableItem => ({
  itemID,
  itemType: "journalArticle",
  fields,
  creators: names.map((name) => {
    const [firstName = "", lastName = ""] = name.split(" ");
    return { firstName, lastName };
  }),
});

const RIVERS = item(1, ["Ada Marsh", "Ben Holt"], {
  title: "Rivers as slow archives of a changing climate",
  date: "2014-05-00 2014",
  publicationTitle: "Journal of River Research",
  volume: "12",
  pages: "301-318",
  DOI: "10.5555/jrr.2014.301",
});
const RIVERS_LONGER = item(2, ["Cora Lind"], {
  title: "Rivers as slow archives of a changing climate and its seasons",
  date: "2016",
});
const QUBITS = item(3, ["Dana Frost", "Eli Quinn", "Finn Osei"], {
  title: "Noise in small circuits",
  date: "2019",
  publicationTitle: "Physical Review Letters",
  volume: "77",
  pages: "120501",
});
const LAKES = item(4, ["Gil Moor"], {
  title: "A preprint on the memory of lakes",
  date: "2021",
  url: "https://arxiv.org/abs/2101.04567",
});

function cited(
  pages: string | readonly string[],
  {
    items = [RIVERS, RIVERS_LONGER, QUBITS, LAKES],
    papers = [] as number[],
  } = {},
) {
  const dictionary = new CitationDictionary();
  for (const one of items) dictionary.add(one);
  const steps = citationsIn(dictionary, [pages].flat(), papers);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

const channels = (...args: Parameters<typeof cited>) =>
  cited(...args).map(({ citedItemID, via }) => [citedItemID, via]);

describe("a reference that prints the title", () => {
  it.each([
    [
      "after a year",
      "Marsh A, Holt B. 2014 Rivers as slow archives of a changing climate. J River Res.",
    ],
    [
      "in quotes",
      "A. Marsh and B. Holt, “Rivers as slow archives of a changing climate,” J. River Res. 12 (2014)",
    ],
    [
      "with other spaces and hyphens",
      "Marsh A. Rivers as slow ar- chives of a chan ging climate. 2014;12:301.",
    ],
    [
      "with the number of a manuscript line in it",
      "Marsh A. Rivers as slow archives 214 of a changing climate. 2014;12:301.",
    ],
  ])("is found %s", (_, text) => {
    expect(channels(text)).toEqual([[1, "title"]]);
  });

  it.each(["「」", "『』"])("is found in the brackets %s", ([open, close]) => {
    const title = "長江流域の水文変化と沿岸の生態系の百年史";
    const book = item(5, ["花 山田"], { title, date: "2018" });
    const quoted = `${open}${title}${close}`;
    for (const text of [
      `山田花 (2018) ${quoted} 東京、岩波書店`,
      `山田花${quoted}東京、岩波書店、2018年`,
    ])
      expect(channels(text, { items: [book] })).toEqual([[5, "title"]]);
  });

  it("is not found in the longer title of another paper", () => {
    const text =
      "Lind C, Marsh A. Rivers as slow archives of a changing climate and its seasons. 2016.";
    expect(channels(text)).toEqual([[2, "title"]]);
  });

  it("is not found in a sentence that uses the words", () => {
    const text =
      "Marsh (2014) sees rivers as slow archives of a changing climate in the north.";
    expect(channels(text)).toEqual([]);
  });

  it("needs the author and the year beside a short title", () => {
    const short = "Noise in small circuits.";
    expect(channels(`D. Frost, E. Quinn, F. Osei. ${short} 2019.`)).toEqual([
      [3, "title"],
    ]);
    expect(channels(`D. Frost, E. Quinn, F. Osei. ${short} 1998.`)).toEqual([]);
    expect(channels(`K. Other. ${short} 2019.`)).toEqual([]);
  });
});

describe("the place of a cited title", () => {
  const title = "Rivers as slow archives of a changing climate";
  const placeOf = (text: string, items: readonly CitableItem[]) =>
    cited(text, { items: [...items] }).map(({ citedItemID, start }) => [
      citedItemID,
      text.slice(0, start).split("\n").length,
    ]);

  it("is its own reference when two papers have the same title", () => {
    const other = item(5, ["Cora Lind"], { title, date: "2015" });
    const text = `[1] C. Lind. ${title}. 2015.\n[2] A. Marsh. ${title}. 2014.`;
    expect(placeOf(text, [RIVERS, other])).toEqual([
      [1, 2],
      [5, 1],
    ]);
  });

  it("is its own reference and not one whose title goes on", () => {
    const text = `[1] A. Marsh. ${title}: a review. 2009.\n[2] A. Marsh. ${title}. 2014.`;
    expect(placeOf(text, [RIVERS])).toEqual([[1, 2]]);
  });

  it("is the reference and not a sentence that names the paper", () => {
    const text = `In “${title},” Marsh asks how.\nA. Marsh. ${title}. 2014.`;
    expect(placeOf(text, [RIVERS])).toEqual([[1, 2]]);
  });
});

describe("a reference that prints a number", () => {
  it("is found by a DOI that a line end divides, but not by a longer DOI", () => {
    expect(channels("See doi:10.5555/jrr. 2014.301. PMID: 4")).toEqual([
      [1, "doi"],
    ]);
    expect(channels("See doi:10.5555/jrr.2014.3012")).toEqual([]);
  });

  it("is found by an arXiv number with its name, but not by the number alone", () => {
    expect(channels("G. Moor, arXiv:2101.04567 (2021)")).toEqual([
      [4, "arxiv"],
    ]);
    expect(channels("a value of 2101.04567 in the table")).toEqual([]);
  });
});

describe("a reference that prints no title", () => {
  const authors = "D. Frost, E. Quinn, and F. Osei";

  it.each([
    [`[4] ${authors}, Phys. Rev. Lett. 77, 120501 (2019).`],
    ["[4] D. Frost et al., Phys. Rev. Lett. 77, 120501 (2019)."],
    [`${authors}, 2019, Physical Review Letters 77 (12), 120501`],
  ])("is found by its authors, journal and place: %s", (text) => {
    expect(channels(text)).toEqual([[3, "untitled"]]);
  });

  it.each([
    ["van der Meer", "A. van der Meer"],
    ["van Dam", "W. van Dam"],
    ["D'Ariano", "G. M. D’Ariano"],
  ])("is found by a first author such as %s", (lastName, printed) => {
    const creators = [{ firstName: "", lastName }, ...QUBITS.creators];
    const items = [{ ...QUBITS, creators }];
    const text = `[4] ${printed}, ${authors}, Phys. Rev. Lett. 77, 120501 (2019).`;
    expect(channels(text, { items })).toEqual([[3, "untitled"]]);
  });

  it.each([
    ["another volume", `${authors}, Phys. Rev. Lett. 78, 120501 (2019).`],
    ["another page", `${authors}, Phys. Rev. Lett. 77, 120502 (2019).`],
    ["another journal", `${authors}, Phys. Rev. B 77, 4 (2019).`],
    [
      "another author between them",
      "D. Frost, K. Winter, E. Quinn, and F. Osei, Phys. Rev. Lett. 77, 120501 (2019).",
    ],
    [
      "another first author",
      `K. Winter, ${authors}, Phys. Rev. Lett. 77, 120501 (2019).`,
    ],
  ])("is not found with %s", (_, text) => {
    expect(channels(text)).toEqual([]);
  });

  it("ends after the year", () => {
    const reference = `Frost, E. Quinn, and F. Osei, Phys. Rev. Lett. 77, 120501 (2019`;
    const text = `[4] D. ${reference}). [5] Next.`;
    const [found] = cited(text);
    expect(text.slice(found!.start, found!.end)).toBe(reference);
  });
});

describe("the paper itself", () => {
  const head =
    "Rivers as slow archives of a changing climate\nA. Marsh, B. Holt, 2014, doi:10.5555/jrr.2014.301";

  it("is not cited by its own PDF, and a second copy of the item is not", () => {
    const items = [RIVERS, { ...RIVERS, itemID: 9 }];
    expect(channels(head, { items }).length).toBe(2);
    expect(channels(head, { items, papers: [1] })).toEqual([]);
  });
});

it("gives the page and the place on the page where the title starts, also when it goes over the page end", () => {
  const first = "Marsh A, Holt B (2014). Rivers as slow archives ";
  const pages = [
    "No reference.\n",
    `${first.trimEnd()}\n`,
    "of a changing climate. J River Res.",
  ];
  const [found] = cited(pages);
  expect(found).toMatchObject({ pageIndex: 1, start: first.indexOf("Rivers") });
  expect((pages[1]! + pages[2]!).slice(found!.start, found!.end)).toBe(
    "Rivers as slow archives\nof a changing climate",
  );
});
